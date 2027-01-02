use crate::canary::{CanaryStart, DeliveryCanary};
use crate::filter::WatchFilter;
#[cfg(target_os = "linux")]
use crate::linux_inotify::{start_linux_inotify, LinuxInotifyState};
#[cfg(target_os = "macos")]
use crate::macos_path_cache::MacosPathCache;
use crate::protocol::{
    DeliveryHealthState, HostToWatcherMessage, NdjsonEmitter, WatcherDeliveryOptions, WatcherEvent,
    WatcherSubscribeOptions, WatcherToHostMessage,
};
#[cfg(target_os = "windows")]
use crate::windows_watcher::WindowsWatcherState;
#[cfg(target_os = "macos")]
use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::sync::atomic::fence;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

mod coalescer;
#[cfg(not(target_os = "linux"))]
mod directory_crawl;
#[cfg(target_os = "macos")]
mod macos_events;
mod request_lines;

use coalescer::{run_coalescer, CoalescerConfig};
#[cfg(target_os = "macos")]
use macos_events::{probe_path_fs, process_non_linux_event_path};
use request_lines::{read_bounded_stdin_line, reply_to_unparsed_request};

const DEFAULT_MAX_EVENTS_PER_BATCH: usize = 5000;
const MAX_STDIN_LINE_BYTES: usize = 4 * 1024 * 1024;
/// Echoes follow recent writes, so a small window (~1 MB full) suffices; evicted files just deliver.
#[cfg(target_os = "macos")]
const MAX_TRACKED_FILE_VERSIONS: usize = 2_048;

struct InFlightSetup {
    cancel: Arc<AtomicBool>,
    done: Arc<(Mutex<bool>, Condvar)>,
}

impl InFlightSetup {
    fn new() -> Self {
        Self {
            cancel: Arc::new(AtomicBool::new(false)),
            done: Arc::new((Mutex::new(false), Condvar::new())),
        }
    }

    fn mark_done(&self) {
        let (lock, cv) = &*self.done;
        if let Ok(mut finished) = lock.lock() {
            *finished = true;
            cv.notify_all();
        }
    }

    fn wait_done_bounded(&self, timeout: Duration) -> bool {
        let (lock, cv) = &*self.done;
        let Ok(mut finished) = lock.lock() else {
            return false;
        };
        let deadline = Instant::now() + timeout;
        while !*finished {
            let rem = deadline.saturating_duration_since(Instant::now());
            if rem.is_zero() {
                break;
            }
            let (next, _) = cv
                .wait_timeout(finished, rem)
                .unwrap_or_else(|e| e.into_inner());
            finished = next;
        }
        *finished
    }
}

#[cfg(target_os = "macos")]
enum MacosBackend {
    FsEvents(Arc<Mutex<Option<RecommendedWatcher>>>),
    ShallowKqueue(Option<crate::macos_shallow_kqueue::MacosShallowKqueue>),
}

enum Subscription {
    Tree(ActiveSubscription),
    File(crate::file_watch::FileWatch),
}

struct ActiveSubscription {
    #[cfg(target_os = "macos")]
    backend: MacosBackend,
    #[cfg(target_os = "windows")]
    win_state: Arc<WindowsWatcherState>,
    #[cfg(target_os = "linux")]
    linux_state: Arc<LinuxInotifyState>,
    #[cfg(target_os = "linux")]
    reader_handle: Option<JoinHandle<()>>,
    coalescer_handle: Option<JoinHandle<()>>,
    stop: Arc<AtomicBool>,
}

pub(crate) enum BatchItem {
    Event(WatcherEvent),
    CrawlNewDir(PathBuf),
    #[cfg(target_os = "windows")]
    WatchShallowParent(PathBuf),
    #[cfg(target_os = "windows")]
    UnwatchShallowParent(PathBuf),
    Overflow,
    RootDeleted,
    WatchError(String),
    Wake,
}

pub fn run_watch_loop() -> io::Result<()> {
    let emitter = NdjsonEmitter::new()?;
    let canary = match DeliveryCanary::start(emitter.clone()) {
        CanaryStart::Started(c) => Some(c),
        CanaryStart::Disabled => {
            // Standalone CLI/test mode without ORCA_WATCHER_CANARY_DIR reports ready immediately.
            emitter.set_canary_health(DeliveryHealthState::Healthy);
            None
        }
        CanaryStart::Failed => {
            // Configured canary failed initialization; do not advertise healthy delivery.
            emitter.set_canary_health(DeliveryHealthState::Unknown);
            None
        }
    };

    let subscriptions: Arc<Mutex<HashMap<u64, Subscription>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let in_flight: Arc<Mutex<HashMap<u64, Arc<InFlightSetup>>>> =
        Arc::new(Mutex::new(HashMap::new()));

    let stdin = io::stdin();
    let mut reader = io::BufReader::new(stdin.lock());
    let mut raw_buf = Vec::new();
    let mut stdin_io_err: Option<io::Error> = None;
    loop {
        let line_res = match read_bounded_stdin_line(&mut reader, &mut raw_buf, MAX_STDIN_LINE_BYTES)
        {
            Ok(Some(res)) => res,
            Ok(None) => break,
            Err(err) => {
                stdin_io_err = Some(err);
                break;
            }
        };
        if emitter.is_closed() {
            break;
        }
        let line = match line_res {
            Ok(s) => s,
            Err(err) => {
                eprintln!("[orca-sidecar] skipped invalid stdin line: {err}");
                continue;
            }
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let msg: HostToWatcherMessage = match serde_json::from_str(trimmed) {
            Ok(parsed) => parsed,
            Err(err) => {
                let err_str = err.to_string();
                eprintln!("[orca-sidecar] invalid message: {err_str}");
                reply_to_unparsed_request(trimmed, &err_str, &emitter);
                continue;
            }
        };
        match msg {
            HostToWatcherMessage::Subscribe {
                id,
                dir,
                opts,
                delivery,
            } => {
                let setup = Arc::new(InFlightSetup::new());
                let (prev_setup, prev_sub) = {
                    let active_guard = in_flight.lock();
                    let subs_guard = subscriptions.lock();
                    let prev_in_flight = active_guard.ok().and_then(|mut active| {
                        let prev = active.insert(id, setup.clone());
                        if let Some(ref p) = prev {
                            p.cancel.store(true, Ordering::Release);
                        }
                        prev
                    });
                    let prev_active = subs_guard.ok().and_then(|mut subs| subs.remove(&id));
                    (prev_in_flight, prev_active)
                };
                // Fence & tear down any previous generation BEFORE emitting SubscribeStarted so
                // old producers can never emit stale events after replacement readiness.
                if let Some(prev) = prev_setup {
                    let _ = prev.wait_done_bounded(Duration::from_millis(500));
                }
                if let Some(prev) = prev_sub {
                    if let Some(c) = &canary {
                        c.note_subscription_removed();
                    }
                    let _ = teardown_subscription(prev);
                }
                let gen_id = emitter.begin_subscription_generation(id);
                emitter.emit(&WatcherToHostMessage::SubscribeStarted { id });
                let subs_ref = subscriptions.clone();
                let in_flight_ref = in_flight.clone();
                let emitter_ref = emitter.clone();
                let canary_ref = canary.clone();
                let setup_ref = setup.clone();
                let spawn_res = thread::Builder::new()
                    .name(format!("orca-sub-{id}"))
                    .spawn(move || {
                        let cancel = setup_ref.cancel.clone();
                        // macOS uses kqueue for these modes, which cannot prove FSEvents delivery.
                        let uses_kqueue = cfg!(target_os = "macos")
                            && matches!(opts.mode.as_deref(), Some("file" | "shallow"));
                        let delivery_canary = canary_ref.clone().filter(|_| !uses_kqueue);
                        let res = if opts.mode.as_deref() == Some("file") {
                            crate::file_watch::start_file_watch(
                                id,
                                gen_id,
                                PathBuf::from(dir),
                                emitter_ref.clone(),
                                delivery_canary,
                            )
                            .map(Subscription::File)
                        } else {
                            start_subscription(
                                id,
                                gen_id,
                                PathBuf::from(dir),
                                opts,
                                delivery,
                                emitter_ref.clone(),
                                cancel.clone(),
                                delivery_canary,
                            )
                            .map(Subscription::Tree)
                        };
                        // Hold in_flight -> subscriptions in a fixed lock order across commit,
                        // canary count update, and Subscribed/SubscribeFailed emission so
                        // Unsubscribe can never race readiness or receive a stale SubscribeFailed.
                        let displaced = {
                            let active_guard = in_flight_ref.lock();
                            let subs_guard = subs_ref.lock();
                            match res {
                                Ok(sub) => {
                                    if let (Ok(mut active), Ok(mut subs)) =
                                        (active_guard, subs_guard)
                                    {
                                        if active
                                            .get(&id)
                                            .is_some_and(|s| Arc::ptr_eq(s, &setup_ref))
                                        {
                                            active.remove(&id);
                                        }
                                        if cancel.load(Ordering::Acquire) {
                                            Some(sub)
                                        } else {
                                            let prev = subs.insert(id, sub);
                                            emitter_ref
                                                .emit(&WatcherToHostMessage::Subscribed { id });
                                            if prev.is_none() {
                                                if let Some(c) = &canary_ref {
                                                    c.note_subscription_added();
                                                }
                                            }
                                            prev
                                        }
                                    } else {
                                        Some(sub)
                                    }
                                }
                                Err(message) => {
                                    let is_owner = active_guard.as_ref().ok().is_some_and(|active| {
                                        active
                                            .get(&id)
                                            .is_some_and(|s| Arc::ptr_eq(s, &setup_ref))
                                    });
                                    if is_owner {
                                        if let Ok(mut active) = active_guard {
                                            active.remove(&id);
                                        }
                                        if !cancel.load(Ordering::Acquire) {
                                            emitter_ref.emit(
                                                &WatcherToHostMessage::SubscribeFailed {
                                                    id,
                                                    message,
                                                },
                                            );
                                            emitter_ref.clear_subscription_generation(id);
                                        }
                                    }
                                    drop(subs_guard);
                                    None
                                }
                            }
                        };
                        if let Some(to_drop) = displaced {
                            let _ = teardown_subscription(to_drop);
                        }
                        setup_ref.mark_done();
                    });
                if let Err(err) = spawn_res {
                    if let Ok(mut active) = in_flight.lock() {
                        if active.get(&id).is_some_and(|s| Arc::ptr_eq(s, &setup)) {
                            active.remove(&id);
                        }
                    }
                    setup.mark_done();
                    emitter.emit(&WatcherToHostMessage::SubscribeFailed {
                        id,
                        message: err.to_string(),
                    });
                    emitter.clear_subscription_generation(id);
                }
            }
            HostToWatcherMessage::Unsubscribe { id } => {
                emitter.clear_subscription_generation(id);
                let (aborted_setup, removed) = {
                    let active_guard = in_flight.lock();
                    let subs_guard = subscriptions.lock();
                    let aborted = active_guard.ok().and_then(|mut active| {
                        let s = active.remove(&id);
                        if let Some(ref setup) = s {
                            setup.cancel.store(true, Ordering::Release);
                        }
                        s
                    });
                    let rem = subs_guard.ok().and_then(|mut s| s.remove(&id));
                    if rem.is_some() {
                        if let Some(c) = &canary {
                            c.note_subscription_removed();
                        }
                    }
                    (aborted, rem)
                };
                let setup_done = aborted_setup
                    .is_none_or(|setup| setup.wait_done_bounded(Duration::from_millis(1500)));
                let teardown_done = removed.is_none_or(teardown_subscription);
                if setup_done && teardown_done {
                    emitter.emit(&WatcherToHostMessage::Unsubscribed { id });
                } else {
                    emitter.emit(&WatcherToHostMessage::UnsubscribeFailed {
                        id,
                        message: "Timed out waiting for native watcher teardown".into(),
                    });
                }
            }
            HostToWatcherMessage::CancelSubscribe { id } => {
                emitter.clear_subscription_generation(id);
                let (aborted_setup, removed) = {
                    let active_guard = in_flight.lock();
                    let subs_guard = subscriptions.lock();
                    let aborted = active_guard.ok().and_then(|mut active| {
                        let s = active.remove(&id);
                        if let Some(ref setup) = s {
                            setup.cancel.store(true, Ordering::Release);
                        }
                        s
                    });
                    let rem = subs_guard.ok().and_then(|mut s| s.remove(&id));
                    if rem.is_some() {
                        if let Some(c) = &canary {
                            c.note_subscription_removed();
                        }
                    }
                    (aborted, rem)
                };
                let teardown_done = removed.is_none_or(teardown_subscription);
                if let Some(setup) = aborted_setup {
                    let _ = setup.wait_done_bounded(Duration::from_millis(500));
                    emitter.emit(&WatcherToHostMessage::CancelRequiresRestart { id });
                } else if teardown_done {
                    emitter.emit(&WatcherToHostMessage::Unsubscribed { id });
                } else {
                    emitter.emit(&WatcherToHostMessage::UnsubscribeFailed {
                        id,
                        message: "Timed out waiting for native watcher teardown".into(),
                    });
                }
            }
        }
    }

    // Parent closed stdin (or stdin errored): cancel in-flight setups and drop every watcher cleanly.
    let pending_setups: Vec<Arc<InFlightSetup>> = in_flight
        .lock()
        .map(|mut active| {
            active
                .drain()
                .map(|(_, s)| {
                    s.cancel.store(true, Ordering::Release);
                    s
                })
                .collect()
        })
        .unwrap_or_default();
    for s in pending_setups {
        let _ = s.wait_done_bounded(Duration::from_millis(500));
    }
    if let Ok(mut subs) = subscriptions.lock() {
        let drained: Vec<Subscription> = subs.drain().map(|(_, s)| s).collect();
        drop(subs);
        for sub in drained {
            let _ = teardown_subscription(sub);
        }
    }
    if let Some(c) = &canary {
        c.shutdown();
    }
    emitter.shutdown();
    if let Some(err) = stdin_io_err {
        return Err(err);
    }
    Ok(())
}

fn teardown_subscription(sub: Subscription) -> bool {
    match sub {
        Subscription::File(watch) => watch.stop(),
        Subscription::Tree(tree) => teardown_tree(tree),
    }
}

fn teardown_tree(mut sub: ActiveSubscription) -> bool {
    sub.stop.store(true, Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    let handles_closed = match &mut sub.backend {
        MacosBackend::FsEvents(watcher) => {
            if let Ok(mut guard) = watcher.lock() {
                *guard = None;
            }
            true
        }
        MacosBackend::ShallowKqueue(kq) => kq.take().is_none_or(|w| w.stop()),
    };
    #[cfg(target_os = "windows")]
    let mut handles_closed = sub.win_state.stop_all(Duration::from_millis(1500));
    #[cfg(target_os = "windows")]
    sub.win_state.wake();
    #[cfg(target_os = "linux")]
    let handles_closed = true;
    #[cfg(target_os = "linux")]
    {
        sub.linux_state.wake();
        if let Some(handle) = sub.reader_handle.take() {
            let _ = handle.join();
        }
    }
    if let Some(handle) = sub.coalescer_handle.take() {
        let _ = handle.join();
    }
    #[cfg(target_os = "windows")]
    {
        // Drain any retiring slots created by the coalescer before it saw sub.stop.
        handles_closed = sub.win_state.stop_all(Duration::from_millis(500)) && handles_closed;
    }
    handles_closed
}

fn validate_backend_choice(backend: Option<&str>) -> Result<(), String> {
    let Some(requested) = backend.filter(|s| !s.is_empty()) else {
        return Ok(());
    };
    let supported = if cfg!(target_os = "macos") {
        requested == "fs-events"
    } else if cfg!(target_os = "linux") {
        requested == "inotify"
    } else if cfg!(target_os = "windows") {
        requested == "windows"
    } else {
        false
    };
    if supported {
        Ok(())
    } else {
        Err(format!("Unsupported native watcher backend: {requested}"))
    }
}

fn validate_root_directory(root: &Path) -> Result<(), String> {
    match std::fs::metadata(root) {
        Ok(meta) if meta.is_dir() => Ok(()),
        Ok(_) => Err(format!("Watch path is not a directory: {}", root.display())),
        Err(_) => Err(format!("Watch directory does not exist: {}", root.display())),
    }
}

#[cfg(target_os = "macos")]
fn root_dir_identity(path: &Path) -> Option<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata(path)
        .ok()
        .filter(|m| m.is_dir())
        .map(|m| (m.dev(), m.ino()))
}

#[cfg(target_os = "linux")]
#[allow(clippy::too_many_arguments)]
fn start_subscription(
    id: u64,
    gen_id: u64,
    root: PathBuf,
    opts: WatcherSubscribeOptions,
    delivery: WatcherDeliveryOptions,
    emitter: NdjsonEmitter,
    stop: Arc<AtomicBool>,
    canary: Option<Arc<DeliveryCanary>>,
) -> Result<ActiveSubscription, String> {
    validate_backend_choice(opts.backend.as_deref())?;
    validate_root_directory(&root)?;
    let filter = Arc::new(WatchFilter::new(root, &opts)?);
    let include_dir_meta = delivery.include_directory_metadata;
    let max_batch = delivery
        .max_events_per_batch
        .unwrap_or(DEFAULT_MAX_EVENTS_PER_BATCH);
    let queue_cap = max_batch.saturating_mul(2).clamp(256, 8192);
    let (tx, rx) = mpsc::sync_channel::<BatchItem>(queue_cap);
    let overflow_pending = Arc::new(AtomicBool::new(false));
    let fatal_error: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

    let (linux_state, reader_handle) = start_linux_inotify(
        id,
        filter.clone(),
        include_dir_meta,
        stop.clone(),
        tx,
        overflow_pending.clone(),
        fatal_error.clone(),
    )?;
    let coalescer_cfg = CoalescerConfig {
        id,
        gen_id,
        stop: stop.clone(),
        max_batch,
        include_dir_meta,
        emitter,
        overflow_pending,
        fatal_error,
        linux_state: linux_state.clone(),
        filter,
        canary,
    };
    let coalescer_handle = match thread::Builder::new()
        .name(format!("orca-watch-{id}"))
        .spawn(move || {
            run_coalescer(rx, coalescer_cfg);
        }) {
        Ok(h) => h,
        Err(err) => {
            stop.store(true, Ordering::Release);
            linux_state.wake();
            let _ = reader_handle.join();
            return Err(err.to_string());
        }
    };

    Ok(ActiveSubscription {
        linux_state,
        reader_handle: Some(reader_handle),
        coalescer_handle: Some(coalescer_handle),
        stop,
    })
}

#[cfg(target_os = "windows")]
#[allow(clippy::too_many_arguments)]
fn start_subscription(
    id: u64,
    gen_id: u64,
    root: PathBuf,
    opts: WatcherSubscribeOptions,
    delivery: WatcherDeliveryOptions,
    emitter: NdjsonEmitter,
    stop: Arc<AtomicBool>,
    canary: Option<Arc<DeliveryCanary>>,
) -> Result<ActiveSubscription, String> {
    validate_backend_choice(opts.backend.as_deref())?;
    validate_root_directory(&root)?;
    let filter = Arc::new(WatchFilter::new(root, &opts)?);
    let include_dir_meta = delivery.include_directory_metadata;
    let max_batch = delivery
        .max_events_per_batch
        .unwrap_or(DEFAULT_MAX_EVENTS_PER_BATCH);
    let queue_cap = max_batch.saturating_mul(2).clamp(256, 8192);
    let (tx, rx) = mpsc::sync_channel::<BatchItem>(queue_cap);
    let overflow_pending = Arc::new(AtomicBool::new(false));
    let shallow_dirty = Arc::new(AtomicBool::new(false));
    let fatal_error: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

    let win_state = WindowsWatcherState::start(
        filter.clone(),
        include_dir_meta,
        tx,
        overflow_pending.clone(),
        shallow_dirty.clone(),
        fatal_error.clone(),
    )?;
    let coalescer_cfg = CoalescerConfig {
        id,
        gen_id,
        stop: stop.clone(),
        max_batch,
        include_dir_meta,
        emitter,
        overflow_pending,
        shallow_dirty,
        fatal_error,
        win_state: win_state.clone(),
        filter,
        canary,
    };
    let coalescer_handle = match thread::Builder::new()
        .name(format!("orca-watch-{id}"))
        .spawn(move || {
            run_coalescer(rx, coalescer_cfg);
        }) {
        Ok(h) => h,
        Err(err) => {
            stop.store(true, Ordering::Release);
            let _ = win_state.stop_all(Duration::from_millis(1000));
            return Err(err.to_string());
        }
    };

    Ok(ActiveSubscription {
        win_state,
        coalescer_handle: Some(coalescer_handle),
        stop,
    })
}

#[cfg(target_os = "macos")]
pub(crate) fn send_bounded(
    tx: &mpsc::SyncSender<BatchItem>,
    overflow_pending: &AtomicBool,
    fatal_error: &Mutex<Option<String>>,
    item: BatchItem,
) {
    if let Err(mpsc::TrySendError::Full(dropped)) = tx.try_send(item) {
        match dropped {
            BatchItem::RootDeleted => {
                if let Ok(mut guard) = fatal_error.lock() {
                    *guard = Some("File watcher root was deleted".into());
                }
            }
            BatchItem::WatchError(message) => {
                if let Ok(mut guard) = fatal_error.lock() {
                    if guard.is_none() {
                        *guard = Some(message);
                    }
                }
            }
            _ => {}
        }
        overflow_pending.store(true, Ordering::SeqCst);
        fence(Ordering::SeqCst);
        let _ = tx.try_send(BatchItem::Wake);
    }
}

#[cfg(target_os = "macos")]
#[allow(clippy::too_many_arguments)]
fn start_subscription(
    id: u64,
    gen_id: u64,
    root: PathBuf,
    opts: WatcherSubscribeOptions,
    delivery: WatcherDeliveryOptions,
    emitter: NdjsonEmitter,
    stop: Arc<AtomicBool>,
    canary: Option<Arc<DeliveryCanary>>,
) -> Result<ActiveSubscription, String> {
    validate_backend_choice(opts.backend.as_deref())?;
    validate_root_directory(&root)?;
    let filter = Arc::new(WatchFilter::new(root, &opts)?);
    let root_identity = Arc::new(Mutex::new(root_dir_identity(filter.root())));
    let include_dir_meta = delivery.include_directory_metadata;
    let max_batch = delivery
        .max_events_per_batch
        .unwrap_or(DEFAULT_MAX_EVENTS_PER_BATCH);
    let queue_cap = max_batch.saturating_mul(2).clamp(256, 8192);
    let (tx, rx) = mpsc::sync_channel::<BatchItem>(queue_cap);
    let overflow_pending = Arc::new(AtomicBool::new(false));
    let fatal_error: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

    let backend = if filter.is_shallow() {
        // Use per-path kqueue EVFILT_VNODE watches for shallow mode so `.git/objects` churn never wakes FSEvents.
        let kq = crate::macos_shallow_kqueue::start_macos_shallow_kqueue(
            filter.clone(),
            include_dir_meta,
            stop.clone(),
            tx,
            overflow_pending.clone(),
            fatal_error.clone(),
        )?;
        MacosBackend::ShallowKqueue(Some(kq))
    } else {
        let cb_filter = filter.clone();
        let cb_root = filter.root().to_path_buf();
        let cb_root_id = root_identity.clone();
        let cb_stop = stop.clone();
        let cb_tx = tx.clone();
        let cb_overflow = overflow_pending.clone();
        let cb_fatal = fatal_error.clone();
        let mut versions = MacosPathCache::new(MAX_TRACKED_FILE_VERSIONS);

        let mut raw_watcher = RecommendedWatcher::new(
            move |res: notify::Result<Event>| {
                if cb_stop.load(Ordering::Acquire) {
                    return;
                }
                let event = match res {
                    Ok(ev) => ev,
                    Err(err) => {
                        versions.clear();
                        match std::fs::metadata(&cb_root) {
                            Ok(m) if m.is_dir() => {
                                if matches!(err.kind, notify::ErrorKind::MaxFilesWatch) {
                                    send_bounded(
                                        &cb_tx,
                                        &cb_overflow,
                                        &cb_fatal,
                                        BatchItem::WatchError(err.to_string()),
                                    );
                                } else {
                                    send_bounded(
                                        &cb_tx,
                                        &cb_overflow,
                                        &cb_fatal,
                                        BatchItem::Overflow,
                                    );
                                }
                            }
                            Err(io_err) if io_err.kind() != io::ErrorKind::NotFound => {
                                // Transient permission/I/O error on root must not fabricate RootDeleted.
                                send_bounded(&cb_tx, &cb_overflow, &cb_fatal, BatchItem::Overflow);
                            }
                            _ => {
                                send_bounded(
                                    &cb_tx,
                                    &cb_overflow,
                                    &cb_fatal,
                                    BatchItem::RootDeleted,
                                );
                            }
                        }
                        return;
                    }
                };
                if event.need_rescan() {
                    versions.clear();
                    send_bounded(&cb_tx, &cb_overflow, &cb_fatal, BatchItem::Overflow);
                    return;
                }
                for (idx, path) in event.paths.iter().enumerate() {
                    let root_deleted = process_non_linux_event_path(
                        &event.kind,
                        path,
                        idx,
                        event.paths.len(),
                        &cb_filter,
                        &cb_root,
                        &cb_root_id,
                        include_dir_meta,
                        &mut |p| probe_path_fs(p, include_dir_meta, &event.kind, &mut versions),
                        &mut |item| send_bounded(&cb_tx, &cb_overflow, &cb_fatal, item),
                    );
                    if root_deleted {
                        return;
                    }
                }
            },
            Config::default(),
        )
        .map_err(|err| err.to_string())?;

        raw_watcher
            .watch(filter.root(), RecursiveMode::Recursive)
            .map_err(|err| err.to_string())?;

        MacosBackend::FsEvents(Arc::new(Mutex::new(Some(raw_watcher))))
    };

    let coalescer_cfg = CoalescerConfig {
        id,
        gen_id,
        stop: stop.clone(),
        max_batch,
        include_dir_meta,
        emitter,
        overflow_pending,
        fatal_error,
        filter,
        canary,
    };
    let coalescer_handle = thread::Builder::new()
        .name(format!("orca-watch-{id}"))
        .spawn(move || {
            run_coalescer(rx, coalescer_cfg);
        })
        .map_err(|err| err.to_string())?;

    Ok(ActiveSubscription {
        backend,
        coalescer_handle: Some(coalescer_handle),
        stop,
    })
}
