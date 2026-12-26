use crate::canary::{CanaryStart, DeliveryCanary};
#[cfg(target_os = "macos")]
use crate::filter::paths_equal_clean;
use crate::filter::WatchFilter;
#[cfg(target_os = "linux")]
use crate::linux_inotify::{start_linux_inotify, LinuxInotifyState};
#[cfg(any(target_os = "macos", test))]
use crate::macos_path_cache::MacosPathCache;
use crate::protocol::{
    DeliveryHealthState, HostToWatcherMessage, NdjsonEmitter, WatcherDeliveryOptions, WatcherEvent,
    WatcherSubscribeOptions, WatcherToHostMessage,
};
#[cfg(target_os = "windows")]
use crate::windows_watcher::WindowsWatcherState;
#[cfg(target_os = "macos")]
use notify::event::{ModifyKind, RenameMode};
#[cfg(target_os = "macos")]
use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::HashMap;
use std::io::{self, BufRead};
use std::path::{Path, PathBuf};
use std::sync::atomic::{fence, AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const COALESCE_WINDOW_MS: u64 = 50;
const DEFAULT_MAX_EVENTS_PER_BATCH: usize = 5000;
const MAX_STDIN_LINE_BYTES: usize = 4 * 1024 * 1024;
/// Bounds overflow channel draining to one channel capacity so a busy producer cannot starve Overflow delivery.
const MAX_OVERFLOW_DRAIN_ITEMS: usize = 8_192;
#[cfg(target_os = "macos")]
const MAX_TRACKED_CREATED_PATHS: usize = 16_384;
/// Echoes follow recent writes, so a small window (~1 MB full) suffices; evicted files just deliver.
#[cfg(target_os = "macos")]
const MAX_TRACKED_FILE_VERSIONS: usize = 2_048;
#[cfg(any(target_os = "macos", test))]
type SeenCreatedCache = MacosPathCache<()>;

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

fn read_bounded_stdin_line<R: BufRead>(
    reader: &mut R,
    buf: &mut Vec<u8>,
    max_bytes: usize,
) -> io::Result<Option<Result<String, String>>> {
    buf.clear();
    let mut oversized = false;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            if buf.is_empty() && !oversized {
                return Ok(None);
            }
            break;
        }
        if let Some(nl) = available.iter().position(|&b| b == b'\n') {
            if !oversized && buf.len().saturating_add(nl) <= max_bytes {
                buf.extend_from_slice(&available[..nl]);
            } else {
                oversized = true;
            }
            reader.consume(nl + 1);
            break;
        }
        if !oversized && buf.len().saturating_add(available.len()) <= max_bytes {
            buf.extend_from_slice(available);
        } else {
            oversized = true;
        }
        let len = available.len();
        reader.consume(len);
    }
    if oversized {
        return Ok(Some(Err(format!(
            "stdin line exceeds maximum length of {max_bytes} bytes"
        ))));
    }
    if buf.ends_with(b"\r") {
        buf.pop();
    }
    match String::from_utf8(std::mem::take(buf)) {
        Ok(s) => Ok(Some(Ok(s))),
        Err(err) => Ok(Some(Err(format!("invalid UTF-8 in stdin line: {err}")))),
    }
}

/// Fallback ASCII top-level field extractor for malformed JSON frames (e.g. lone UTF-16 surrogates
/// in `dir` that cause `serde_json::from_str::<Value>` itself to fail) so correlated failures still
/// reply without ever matching nested object keys.
fn extract_raw_op_and_id(raw: &str) -> Option<(String, u64)> {
    let bytes = raw.as_bytes();
    let mut i = 0usize;
    let mut depth = 0i32;
    let mut op: Option<String> = None;
    let mut id: Option<u64> = None;
    while i < bytes.len() {
        match bytes[i] {
            b'{' | b'[' => {
                depth += 1;
                i += 1;
            }
            b'}' | b']' => {
                depth -= 1;
                i += 1;
            }
            b'"' => {
                let start = i + 1;
                i += 1;
                while i < bytes.len() {
                    if bytes[i] == b'\\' {
                        i = (i + 2).min(bytes.len());
                        continue;
                    }
                    if bytes[i] == b'"' {
                        break;
                    }
                    i += 1;
                }
                let end = i;
                if i < bytes.len() {
                    i += 1;
                }
                if depth == 1 {
                    let key = &raw[start..end];
                    let mut j = i;
                    while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                        j += 1;
                    }
                    if j < bytes.len() && bytes[j] == b':' {
                        j += 1;
                        while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                            j += 1;
                        }
                        if key == "op" && op.is_none() && j < bytes.len() && bytes[j] == b'"' {
                            let val_start = j + 1;
                            let mut k = val_start;
                            while k < bytes.len() && bytes[k] != b'"' {
                                if bytes[k] == b'\\' {
                                    k = (k + 2).min(bytes.len());
                                    continue;
                                }
                                k += 1;
                            }
                            if k < bytes.len() {
                                op = Some(raw[val_start..k].to_string());
                                i = k + 1;
                            }
                        } else if key == "id" && id.is_none() {
                            let mut k = j;
                            while k < bytes.len() && bytes[k].is_ascii_digit() {
                                k += 1;
                            }
                            if k > j {
                                if let Ok(parsed) = raw[j..k].parse::<u64>() {
                                    id = Some(parsed);
                                    i = k;
                                }
                            }
                        }
                    }
                }
            }
            _ => {
                i += 1;
            }
        }
        if op.is_some() && id.is_some() {
            break;
        }
    }
    Some((op?, id?))
}

fn reply_to_unparsed_request(raw: &str, err_msg: &str, emitter: &NdjsonEmitter) {
    let parsed_pair = serde_json::from_str::<serde_json::Value>(raw)
        .ok()
        .and_then(|val| {
            let id = val.get("id").and_then(serde_json::Value::as_u64)?;
            let op = val.get("op").and_then(serde_json::Value::as_str)?.to_string();
            Some((op, id))
        })
        .or_else(|| extract_raw_op_and_id(raw));
    let Some((op, id)) = parsed_pair else {
        return;
    };
    match op.as_str() {
        "subscribe" => {
            emitter.emit(&WatcherToHostMessage::SubscribeFailed {
                id,
                message: format!("Invalid subscribe message: {err_msg}"),
            });
        }
        "unsubscribe" => {
            // Never acknowledge a malformed unsubscribe as `unsubscribed` without tearing down the watch.
            emitter.emit(&WatcherToHostMessage::UnsubscribeFailed {
                id,
                message: format!("Invalid unsubscribe message: {err_msg}"),
            });
        }
        "cancel-subscribe" => {
            emitter.emit(&WatcherToHostMessage::CancelRequiresRestart { id });
        }
        _ => {}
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
                        let res = if opts.mode.as_deref() == Some("file") {
                            crate::file_watch::start_file_watch(
                                id,
                                gen_id,
                                PathBuf::from(dir),
                                emitter_ref.clone(),
                                canary_ref.clone(),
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
                                canary_ref.clone(),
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
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PathProbe {
    /// Path exists; `is_real_dir` uses lstat (no-follow), `public_is_dir` uses stat ONLY when requested.
    Exists {
        is_real_dir: bool,
        public_is_dir: bool,
        identity: Option<(u64, u64)>,
    },
    NotFound,
    /// PermissionDenied or transient I/O error: never invent a false deletion event.
    Error,
    /// Regular file whose stat matches the last one seen (an xattr echo). Whole-second mtimes
    /// (`mtime_nsec == 0`) never match, so coarse-timestamp filesystems always deliver.
    Unchanged,
}

#[cfg(target_os = "macos")]
#[derive(Clone, Copy, PartialEq, Eq)]
struct FileVersion {
    identity: (u64, u64),
    size: u64,
    mtime: (i64, i64),
    mode: u32,
    owner: (u32, u32),
}

#[cfg(target_os = "macos")]
fn probe_path_fs(
    path: &Path,
    include_dir_meta: bool,
    kind: &EventKind,
    versions: &mut MacosPathCache<FileVersion>,
) -> PathProbe {
    use std::os::unix::fs::MetadataExt;
    match std::fs::symlink_metadata(path) {
        Ok(lmeta) => {
            let is_real_dir = lmeta.is_dir();
            let public_is_dir = if include_dir_meta && lmeta.file_type().is_symlink() {
                std::fs::metadata(path).is_ok_and(|m| m.is_dir())
            } else {
                is_real_dir
            };
            let identity = (lmeta.dev(), lmeta.ino());
            let structural = matches!(
                kind,
                EventKind::Modify(ModifyKind::Name(_)) | EventKind::Remove(_)
            );
            // `RenameMode::From` is only synthesized for `ROOT_CHANGED` on macOS FSEvents.
            let is_root_change = matches!(
                kind,
                EventKind::Modify(ModifyKind::Name(RenameMode::From))
            );
            if lmeta.is_file() {
                let version = FileVersion {
                    identity,
                    size: lmeta.len(),
                    mtime: (lmeta.mtime(), lmeta.mtime_nsec()),
                    mode: lmeta.mode(),
                    owner: (lmeta.uid(), lmeta.gid()),
                };
                let previous = versions.insert(&path.to_string_lossy(), version);
                // FSEvents repeats create/data/rename/remove flags on later xattr writes; ctime alone is not an edit.
                // Real deletes hit NotFound below; real renames and atomic replacements change path or inode/version.
                if !is_root_change && version.mtime.1 != 0 && previous == Some(version) {
                    return PathProbe::Unchanged;
                }
            } else if structural {
                versions.remove(&path.to_string_lossy());
            }
            PathProbe::Exists {
                is_real_dir,
                public_is_dir,
                identity: Some(identity),
            }
        }
        Err(err) => {
            versions.remove(&path.to_string_lossy());
            if err.kind() == io::ErrorKind::NotFound {
                PathProbe::NotFound
            } else {
                PathProbe::Error
            }
        }
    }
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

#[cfg(target_os = "macos")]
fn read_dir_nofollow_macos(dir: &Path) -> io::Result<Vec<(std::ffi::OsString, Option<bool>, bool)>> {
    use std::ffi::{CString, OsString};
    use std::os::unix::ffi::{OsStrExt, OsStringExt};
    let c_path = CString::new(dir.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "path contains NUL"))?;
    // SAFETY: c_path is a valid NUL-terminated path string.
    let fd = unsafe {
        libc::open(
            c_path.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: fd is a valid open directory descriptor; fdopendir takes ownership on success.
    let dirp = unsafe { libc::fdopendir(fd) };
    if dirp.is_null() {
        let err = io::Error::last_os_error();
        // SAFETY: fdopendir failed so fd is still owned by us.
        unsafe {
            libc::close(fd);
        }
        return Err(err);
    }
    let mut entries = Vec::new();
    loop {
        // SAFETY: clearing thread-local errno before readdir distinguishes EOF from I/O errors.
        unsafe {
            *libc::__error() = 0;
        }
        // SAFETY: dirp is an open DIR* owned by this function.
        let ent = unsafe { libc::readdir(dirp) };
        if ent.is_null() {
            let err = io::Error::last_os_error();
            if err.raw_os_error().unwrap_or(0) != 0 {
                // SAFETY: dirp is valid and closed exactly once here (which also closes fd).
                unsafe {
                    libc::closedir(dirp);
                }
                return Err(err);
            }
            break;
        }
        // SAFETY: ent is a valid dirent pointer returned by readdir.
        let (name_bytes, d_type) = unsafe {
            let name_ptr = (*ent).d_name.as_ptr();
            let cstr = std::ffi::CStr::from_ptr(name_ptr);
            (cstr.to_bytes().to_vec(), (*ent).d_type)
        };
        if name_bytes == b"." || name_bytes == b".." {
            continue;
        }
        let name = OsString::from_vec(name_bytes);
        let (is_dir, is_symlink) = match d_type {
            libc::DT_DIR => (Some(true), false),
            libc::DT_LNK => (Some(false), true),
            libc::DT_REG | libc::DT_FIFO | libc::DT_SOCK | libc::DT_BLK | libc::DT_CHR => {
                (Some(false), false)
            }
            _ => (None, false),
        };
        entries.push((name, is_dir, is_symlink));
    }
    // SAFETY: dirp is closed exactly once here (also closing fd).
    unsafe {
        libc::closedir(dirp);
    }
    Ok(entries)
}

#[cfg(not(target_os = "linux"))]
fn crawl_dir_tree(
    start: &Path,
    filter: &WatchFilter,
    stop: &AtomicBool,
    include_dir_meta: bool,
    max_synthesized: usize,
    synthesized: &mut Vec<WatcherEvent>,
) -> bool {
    // Never follow a replacement symlink at the crawl root.
    #[cfg(target_os = "windows")]
    let start_probe = filter.to_native_path(start);
    #[cfg(not(target_os = "windows"))]
    let start_probe = start.to_path_buf();
    let Ok(start_meta) = std::fs::symlink_metadata(&start_probe) else {
        return false;
    };
    if !start_meta.is_dir() {
        return false;
    }
    let mut stack = vec![start.to_path_buf()];
    while let Some(dir) = stack.pop() {
        if stop.load(Ordering::Acquire) {
            return false;
        }
        #[cfg(target_os = "macos")]
        {
            let Ok(entries) = read_dir_nofollow_macos(&dir) else {
                continue;
            };
            for (name, dt_is_dir, mut is_symlink) in entries {
                if stop.load(Ordering::Acquire) {
                    return false;
                }
                let child_path = dir.join(&name);
                if filter.is_ignored(&child_path) {
                    continue;
                }
                let is_real_dir = match dt_is_dir {
                    Some(v) => v,
                    None => match std::fs::symlink_metadata(&child_path) {
                        Ok(m) => {
                            is_symlink = m.file_type().is_symlink();
                            m.is_dir()
                        }
                        Err(_) => continue,
                    },
                };
                if is_real_dir {
                    stack.push(child_path.clone());
                }
                if filter.should_emit(&child_path) {
                    if synthesized.len() >= max_synthesized {
                        synthesized.clear();
                        return true;
                    }
                    let pub_is_dir = if include_dir_meta {
                        Some(if is_symlink {
                            std::fs::metadata(&child_path).is_ok_and(|m| m.is_dir())
                        } else {
                            is_real_dir
                        })
                    } else {
                        None
                    };
                    synthesized.push(WatcherEvent {
                        kind: "create",
                        path: child_path.to_string_lossy().into_owned(),
                        is_directory: pub_is_dir,
                    });
                }
            }
        }
        #[cfg(target_os = "windows")]
        {
            let native_dir = filter.to_native_path(&dir);
            if !std::fs::symlink_metadata(&native_dir).is_ok_and(|m| m.is_dir()) {
                continue;
            }
            let Ok(entries) = std::fs::read_dir(&native_dir) else {
                continue;
            };
            for entry in entries.flatten() {
                if stop.load(Ordering::Acquire) {
                    return false;
                }
                let child_path = dir.join(entry.file_name());
                if filter.is_ignored(&child_path) {
                    continue;
                }
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                let is_real_dir = ft.is_dir();
                if is_real_dir {
                    stack.push(child_path.clone());
                }
                if filter.should_emit(&child_path) {
                    if synthesized.len() >= max_synthesized {
                        synthesized.clear();
                        return true;
                    }
                    let pub_is_dir = if include_dir_meta {
                        Some(if ft.is_symlink() {
                            std::fs::metadata(entry.path()).is_ok_and(|m| m.is_dir())
                        } else {
                            is_real_dir
                        })
                    } else {
                        None
                    };
                    synthesized.push(WatcherEvent {
                        kind: "create",
                        path: child_path.to_string_lossy().into_owned(),
                        is_directory: pub_is_dir,
                    });
                }
            }
        }
    }
    false
}

#[cfg(target_os = "macos")]
#[allow(clippy::too_many_arguments)]
fn process_non_linux_event_path<P, E>(
    event_kind: &EventKind,
    path: &Path,
    path_index: usize,
    path_count: usize,
    filter: &WatchFilter,
    root: &Path,
    root_identity: &Mutex<Option<(u64, u64)>>,
    include_dir_meta: bool,
    probe: &mut P,
    emit: &mut E,
) -> bool
where
    P: FnMut(&Path) -> PathProbe,
    E: FnMut(BatchItem),
{
    if paths_equal_clean(path, root) {
        let Some(kind) = normalize_event_kind_no_stat(event_kind, path_index, path_count) else {
            return false;
        };
        match probe(path) {
            PathProbe::Unchanged => return false,
            PathProbe::NotFound => {
                emit(BatchItem::RootDeleted);
                return true;
            }
            PathProbe::Exists {
                is_real_dir,
                identity,
                ..
            } => {
                if !is_real_dir {
                    // Watched directory was replaced by a regular file or symlink.
                    emit(BatchItem::RootDeleted);
                    return true;
                }
                if let Ok(mut slot) = root_identity.lock() {
                    if slot.is_some() && identity != *slot {
                        // Adopt the replacement directory's identity and emit ONE overflow
                        // so subsequent ordinary events on the replacement do not spam overflows.
                        *slot = identity;
                        emit(BatchItem::Overflow);
                        return false;
                    }
                }
                if matches!(kind, "create" | "rename" | "delete") {
                    emit(BatchItem::Overflow);
                }
                return false;
            }
            PathProbe::Error => {
                emit(BatchItem::Overflow);
                return false;
            }
        }
    }

    // Apply exclusions purely on path strings before any lstat/filesystem probe.
    let should_emit = filter.should_emit(path);
    let is_shallow_parent = filter.is_shallow_include_parent(path);
    if !should_emit && !is_shallow_parent {
        return false;
    }

    let Some(mut kind) = normalize_event_kind_no_stat(event_kind, path_index, path_count) else {
        return false;
    };

    let (is_real_dir_now, pub_is_dir_now) = match probe(path) {
        PathProbe::Unchanged => return false,
        PathProbe::NotFound => {
            kind = "delete";
            (false, false)
        }
        PathProbe::Error => {
            // PermissionDenied or transient I/O error: never fabricate a false delete.
            emit(BatchItem::Overflow);
            return false;
        }
        PathProbe::Exists {
            is_real_dir,
            public_is_dir,
            ..
        } => {
            if kind == "delete" {
                kind = "update";
            } else if kind == "rename" {
                kind = "create";
            }
            (is_real_dir, public_is_dir)
        }
    };

    if is_shallow_parent {
        if kind == "delete" {
            for inc in filter.configured_included_files_under(path) {
                emit(BatchItem::Event(WatcherEvent {
                    kind: "delete",
                    path: inc.to_string_lossy().into_owned(),
                    is_directory: None,
                }));
            }
        } else if kind == "create" && is_real_dir_now {
            // Synthesize allowed includes already inside a populated moved-in shallow parent.
            for existing in filter.existing_included_files_under(path) {
                emit(BatchItem::Event(WatcherEvent {
                    kind: "create",
                    path: existing.to_string_lossy().into_owned(),
                    is_directory: if include_dir_meta { Some(false) } else { None },
                }));
            }
        }
    }
    if !should_emit {
        return false;
    }
    if kind == "create" && !filter.is_shallow() && is_real_dir_now {
        emit(BatchItem::CrawlNewDir(path.to_path_buf()));
    }
    let is_directory = if include_dir_meta && kind != "delete" {
        Some(pub_is_dir_now)
    } else {
        None
    };
    emit(BatchItem::Event(WatcherEvent {
        kind,
        path: path.to_string_lossy().into_owned(),
        is_directory,
    }));
    false
}

#[cfg(target_os = "macos")]
fn normalize_event_kind_no_stat(
    kind: &EventKind,
    path_index: usize,
    path_count: usize,
) -> Option<&'static str> {
    match kind {
        EventKind::Create(_) => Some("create"),
        EventKind::Remove(_) => Some("delete"),
        EventKind::Modify(ModifyKind::Name(RenameMode::From)) => Some("delete"),
        EventKind::Modify(ModifyKind::Name(RenameMode::To)) => Some("create"),
        EventKind::Modify(ModifyKind::Name(RenameMode::Both)) if path_count == 2 => {
            if path_index == 0 {
                Some("delete")
            } else {
                Some("create")
            }
        }
        EventKind::Modify(ModifyKind::Name(_)) => Some("rename"),
        // Pure xattr and FinderInfo changes never modify content, permissions, or ownership.
        EventKind::Modify(ModifyKind::Metadata(
            notify::event::MetadataKind::Extended | notify::event::MetadataKind::Other,
        )) => None,
        EventKind::Modify(_) => Some("update"),
        _ => None,
    }
}

fn merge_event(pending: &mut HashMap<String, WatcherEvent>, ev: WatcherEvent) {
    if let Some(existing) = pending.get_mut(&ev.path) {
        // Preserve `create` when an immediate `update` lands in the same coalescing window,
        // and never let a trailing `update` (e.g. unlinked-open-file write/close) overwrite `delete`.
        if (existing.kind == "create" || existing.kind == "delete") && ev.kind == "update" {
            if existing.kind == "create" && ev.is_directory.is_some() {
                existing.is_directory = ev.is_directory;
            }
            return;
        }
        *existing = ev;
    } else {
        pending.insert(ev.path.clone(), ev);
    }
}

struct CoalescerConfig {
    id: u64,
    gen_id: u64,
    stop: Arc<AtomicBool>,
    max_batch: usize,
    include_dir_meta: bool,
    emitter: NdjsonEmitter,
    overflow_pending: Arc<AtomicBool>,
    #[cfg(target_os = "windows")]
    shallow_dirty: Arc<AtomicBool>,
    fatal_error: Arc<Mutex<Option<String>>>,
    #[cfg(target_os = "linux")]
    linux_state: Arc<LinuxInotifyState>,
    #[cfg(target_os = "windows")]
    win_state: Arc<WindowsWatcherState>,
    filter: Arc<WatchFilter>,
    canary: Option<Arc<DeliveryCanary>>,
}

fn run_coalescer(rx: mpsc::Receiver<BatchItem>, cfg: CoalescerConfig) {
    let CoalescerConfig {
        id,
        gen_id,
        stop,
        max_batch,
        include_dir_meta,
        emitter,
        overflow_pending,
        #[cfg(target_os = "windows")]
        shallow_dirty,
        fatal_error,
        #[cfg(target_os = "linux")]
        linux_state,
        #[cfg(target_os = "windows")]
        win_state,
        filter,
        canary,
    } = cfg;
    let window = Duration::from_millis(COALESCE_WINDOW_MS);
    let mut pending: HashMap<String, WatcherEvent> = HashMap::new();
    let mut flush_at: Option<Instant> = None;
    #[cfg(target_os = "macos")]
    let mut seen_created = SeenCreatedCache::new(MAX_TRACKED_CREATED_PATHS);

    loop {
        fence(Ordering::SeqCst);
        if stop.load(Ordering::SeqCst) {
            return;
        }
        if overflow_pending.swap(false, Ordering::SeqCst) {
            pending.clear();
            flush_at = None;
            #[cfg(target_os = "macos")]
            seen_created.clear();
            let mut terminal_err: Option<String> = None;
            #[cfg(target_os = "linux")]
            {
                // Drain at most one channel capacity of stale items while preserving watch
                // recovery and terminal signals (still emitting Overflow ahead of WatchError).
                for _ in 0..MAX_OVERFLOW_DRAIN_ITEMS {
                    let Ok(queued) = rx.try_recv() else {
                        break;
                    };
                    match queued {
                        BatchItem::CrawlNewDir(dir) => linux_state.defer_crawl_dir(dir),
                        BatchItem::Overflow => linux_state.request_full_rescan(),
                        BatchItem::RootDeleted => {
                            terminal_err = Some("File watcher root was deleted".into());
                            break;
                        }
                        BatchItem::WatchError(message) => {
                            terminal_err = Some(message);
                            break;
                        }
                        BatchItem::Event(_) | BatchItem::Wake => {}
                    }
                }
            }
            #[cfg(not(target_os = "linux"))]
            {
                for _ in 0..MAX_OVERFLOW_DRAIN_ITEMS {
                    let Ok(queued) = rx.try_recv() else {
                        break;
                    };
                    match queued {
                        #[cfg(target_os = "windows")]
                        BatchItem::WatchShallowParent(_) | BatchItem::UnwatchShallowParent(_) => {
                            shallow_dirty.store(true, Ordering::Release);
                        }
                        BatchItem::RootDeleted => {
                            terminal_err = Some("File watcher root was deleted".into());
                            break;
                        }
                        BatchItem::WatchError(message) => {
                            terminal_err = Some(message);
                            break;
                        }
                        BatchItem::Event(_)
                        | BatchItem::CrawlNewDir(_)
                        | BatchItem::Overflow
                        | BatchItem::Wake => {}
                    }
                }
            }
            // Always emit Overflow BEFORE any terminal error (queued or latched in fatal_error).
            if let Some(c) = &canary {
                c.note_native_delivery();
            }
            emitter.emit_for_gen(gen_id, &WatcherToHostMessage::Overflow { id });
            if terminal_err.is_none() {
                terminal_err = fatal_error.lock().ok().and_then(|mut g| g.take());
            }
            if let Some(message) = terminal_err {
                stop.store(true, Ordering::Release);
                emitter.emit_for_gen(gen_id, &WatcherToHostMessage::WatchError { id, message });
                return;
            }
            #[cfg(target_os = "windows")]
            if filter.is_shallow() && shallow_dirty.swap(false, Ordering::AcqRel) {
                if let Err(message) = win_state.resync_shallow_parents() {
                    stop.store(true, Ordering::Release);
                    emitter.emit_for_gen(gen_id, &WatcherToHostMessage::WatchError { id, message });
                    return;
                }
            }
            #[cfg(target_os = "linux")]
            match linux_state.recover_deferred_watches(&filter, &stop) {
                Ok(true) => {
                    emitter.emit_for_gen(gen_id, &WatcherToHostMessage::Overflow { id });
                }
                Ok(false) => {}
                Err(message) => {
                    stop.store(true, Ordering::Release);
                    emitter.emit_for_gen(gen_id, &WatcherToHostMessage::WatchError { id, message });
                    return;
                }
            }
            continue;
        }
        if let Some(message) = fatal_error.lock().ok().and_then(|mut g| g.take()) {
            pending.clear();
            stop.store(true, Ordering::Release);
            emitter.emit_for_gen(gen_id, &WatcherToHostMessage::WatchError { id, message });
            return;
        }
        // Check deadline BEFORE recv_timeout so continuous writes can never starve a flush.
        if let Some(deadline) = flush_at {
            if Instant::now() >= deadline {
                #[cfg(target_os = "macos")]
                flush_pending_macos(
                    id,
                    gen_id,
                    &mut pending,
                    &mut seen_created,
                    &emitter,
                    canary.as_deref(),
                );
                #[cfg(not(target_os = "macos"))]
                flush_pending(id, gen_id, &mut pending, &emitter, canary.as_deref());
                flush_at = None;
                continue;
            }
        }
        let item = match flush_at {
            Some(deadline) => {
                let remaining = deadline.saturating_duration_since(Instant::now());
                match rx.recv_timeout(remaining) {
                    Ok(ev) => ev,
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        #[cfg(target_os = "macos")]
                        flush_pending_macos(
                            id,
                            gen_id,
                            &mut pending,
                            &mut seen_created,
                            &emitter,
                            canary.as_deref(),
                        );
                        #[cfg(not(target_os = "macos"))]
                        flush_pending(id, gen_id, &mut pending, &emitter, canary.as_deref());
                        flush_at = None;
                        continue;
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => {
                        if !stop.load(Ordering::SeqCst) {
                            emitter.emit_for_gen(
                                gen_id,
                                &WatcherToHostMessage::WatchError {
                                    id,
                                    message: "File watcher backend stopped unexpectedly".into(),
                                },
                            );
                        }
                        return;
                    }
                }
            }
            None => match rx.recv() {
                Ok(ev) => ev,
                Err(mpsc::RecvError) => {
                    if !stop.load(Ordering::SeqCst) {
                        emitter.emit_for_gen(
                            gen_id,
                            &WatcherToHostMessage::WatchError {
                                id,
                                message: "File watcher backend stopped unexpectedly".into(),
                            },
                        );
                    }
                    return;
                }
            },
        };
        if stop.load(Ordering::SeqCst) {
            continue;
        }
        match item {
            #[cfg(target_os = "windows")]
            BatchItem::UnwatchShallowParent(dir) => {
                win_state.unwatch_dir(&dir);
            }
            #[cfg(target_os = "windows")]
            BatchItem::WatchShallowParent(dir) => {
                if let Err(message) = win_state.watch_dir(&dir, false, false) {
                    if !message.contains("os error 2") && !message.contains("os error 3") {
                        pending.clear();
                        stop.store(true, Ordering::Release);
                        emitter.emit_for_gen(
                            gen_id,
                            &WatcherToHostMessage::WatchError { id, message },
                        );
                        return;
                    }
                }
                if let Err(message) = win_state.resync_shallow_parents() {
                    pending.clear();
                    stop.store(true, Ordering::Release);
                    emitter.emit_for_gen(
                        gen_id,
                        &WatcherToHostMessage::WatchError { id, message },
                    );
                    return;
                }
                for existing_file in filter.existing_included_files_under(&dir) {
                    merge_event(
                        &mut pending,
                        WatcherEvent {
                            kind: "create",
                            path: existing_file.to_string_lossy().into_owned(),
                            is_directory: if include_dir_meta { Some(false) } else { None },
                        },
                    );
                    if pending.len() > max_batch {
                        pending.clear();
                        flush_at = None;
                        emitter.emit_for_gen(gen_id, &WatcherToHostMessage::Overflow { id });
                        break;
                    }
                    if flush_at.is_none() {
                        flush_at = Some(Instant::now() + Duration::from_millis(COALESCE_WINDOW_MS));
                    }
                }
            }
            BatchItem::CrawlNewDir(dir) => {
                // On macOS, FSEvents keeps ItemCreated sticky on existing dirs; skip re-crawling them.
                #[cfg(target_os = "macos")]
                {
                    let dir_key = dir.to_string_lossy().into_owned();
                    if seen_created.contains(&dir_key) {
                        continue;
                    }
                }
                let mut synthesized = Vec::new();
                #[cfg(target_os = "linux")]
                let (overflowed, fatal_err) = match linux_state.register_tree(
                    &dir,
                    &filter,
                    &stop,
                    include_dir_meta,
                    max_batch.saturating_add(1),
                    Some(&mut synthesized),
                ) {
                    Ok(outcome) => (outcome.overflowed, None),
                    Err(msg) => (false, Some(msg)),
                };
                #[cfg(not(target_os = "linux"))]
                let (overflowed, fatal_err) = (
                    crawl_dir_tree(
                        &dir,
                        &filter,
                        &stop,
                        include_dir_meta,
                        max_batch.saturating_add(1),
                        &mut synthesized,
                    ),
                    None::<String>,
                );
                if let Some(message) = fatal_err {
                    pending.clear();
                    stop.store(true, Ordering::Release);
                    emitter.emit_for_gen(gen_id, &WatcherToHostMessage::WatchError { id, message });
                    return;
                }
                if overflowed {
                    pending.clear();
                    flush_at = None;
                    #[cfg(target_os = "macos")]
                    seen_created.clear();
                    emitter.emit_for_gen(gen_id, &WatcherToHostMessage::Overflow { id });
                } else if !synthesized.is_empty() {
                    if flush_at.is_none() {
                        flush_at = Some(Instant::now() + window);
                    }
                    for ev in synthesized {
                        merge_event(&mut pending, ev);
                    }
                    if pending.len() > max_batch {
                        pending.clear();
                        flush_at = None;
                        #[cfg(target_os = "macos")]
                        seen_created.clear();
                        emitter.emit_for_gen(gen_id, &WatcherToHostMessage::Overflow { id });
                    }
                }
            }
            BatchItem::RootDeleted => {
                #[cfg(target_os = "macos")]
                flush_pending_macos(
                    id,
                    gen_id,
                    &mut pending,
                    &mut seen_created,
                    &emitter,
                    canary.as_deref(),
                );
                #[cfg(not(target_os = "macos"))]
                flush_pending(id, gen_id, &mut pending, &emitter, canary.as_deref());
                stop.store(true, Ordering::Release);
                emitter.emit_for_gen(
                    gen_id,
                    &WatcherToHostMessage::WatchError {
                        id,
                        message: "File watcher root was deleted".into(),
                    },
                );
                return;
            }
            BatchItem::WatchError(message) => {
                pending.clear();
                stop.store(true, Ordering::Release);
                emitter.emit_for_gen(gen_id, &WatcherToHostMessage::WatchError { id, message });
                return;
            }
            BatchItem::Overflow => {
                pending.clear();
                flush_at = None;
                #[cfg(target_os = "macos")]
                seen_created.clear();
                if let Some(c) = &canary {
                    c.note_native_delivery();
                }
                emitter.emit_for_gen(gen_id, &WatcherToHostMessage::Overflow { id });
                #[cfg(target_os = "windows")]
                if filter.is_shallow() && shallow_dirty.swap(false, Ordering::AcqRel) {
                    if let Err(message) = win_state.resync_shallow_parents() {
                        stop.store(true, Ordering::Release);
                        emitter.emit_for_gen(
                            gen_id,
                            &WatcherToHostMessage::WatchError { id, message },
                        );
                        return;
                    }
                }
                #[cfg(target_os = "linux")]
                match linux_state.recover_deferred_watches(&filter, &stop) {
                    Ok(true) => {
                        emitter.emit_for_gen(gen_id, &WatcherToHostMessage::Overflow { id });
                    }
                    Ok(false) => {}
                    Err(message) => {
                        stop.store(true, Ordering::Release);
                        emitter.emit_for_gen(
                            gen_id,
                            &WatcherToHostMessage::WatchError { id, message },
                        );
                        return;
                    }
                }
            }
            BatchItem::Event(ev) => {
                // On macOS, invalidate SeenCreatedCache IMMEDIATELY on delete (before flush) so
                // a same-window delete+recreate of a directory crawls its children and emits `create`.
                #[cfg(target_os = "macos")]
                if ev.kind == "delete" {
                    seen_created.remove_subtree(&ev.path);
                }
                if flush_at.is_none() {
                    flush_at = Some(Instant::now() + window);
                }
                merge_event(&mut pending, ev);
                if pending.len() > max_batch {
                    pending.clear();
                    flush_at = None;
                    #[cfg(target_os = "macos")]
                    seen_created.clear();
                    emitter.emit_for_gen(gen_id, &WatcherToHostMessage::Overflow { id });
                }
            }
            BatchItem::Wake => {}
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn flush_pending(
    id: u64,
    gen_id: u64,
    pending: &mut HashMap<String, WatcherEvent>,
    emitter: &NdjsonEmitter,
    canary: Option<&DeliveryCanary>,
) {
    if pending.is_empty() {
        return;
    }
    if let Some(c) = canary {
        c.note_native_delivery();
    }
    let events: Vec<WatcherEvent> = pending.drain().map(|(_, ev)| ev).collect();
    let _ = emitter.emit_for_gen(gen_id, &WatcherToHostMessage::Events { id, events });
}

#[cfg(target_os = "macos")]
fn flush_pending_macos(
    id: u64,
    gen_id: u64,
    pending: &mut HashMap<String, WatcherEvent>,
    seen_created: &mut SeenCreatedCache,
    emitter: &NdjsonEmitter,
    canary: Option<&DeliveryCanary>,
) {
    if pending.is_empty() {
        return;
    }
    if let Some(c) = canary {
        c.note_native_delivery();
    }
    // macOS FSEvents keeps kFSEventStreamEventFlagItemCreated sticky across subsequent writes.
    let events: Vec<WatcherEvent> = pending
        .drain()
        .map(|(_, mut ev)| {
            if ev.kind == "delete" {
                seen_created.remove_subtree(&ev.path);
            } else if ev.kind == "create" {
                if seen_created.contains(&ev.path) {
                    ev.kind = "update";
                } else {
                    seen_created.insert(&ev.path, ());
                }
            }
            ev
        })
        .collect();
    if emitter.emit_for_gen(gen_id, &WatcherToHostMessage::Events { id, events }) {
        // Outbound queue overflow dropped this batch: clear cache so recreated paths re-crawl cleanly.
        seen_created.clear();
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use notify::event::{CreateKind, DataChange, RemoveKind};

    fn probe_exists(is_dir: bool) -> PathProbe {
        PathProbe::Exists {
            is_real_dir: is_dir,
            public_is_dir: is_dir,
            identity: Some((1, 1)),
        }
    }

    #[test]
    fn xattr_echoes_do_not_hide_real_file_changes() {
        use std::fs::{self, File, FileTimes, Permissions};
        use std::os::unix::fs::PermissionsExt;
        use std::process::Command;
        use std::time::{SystemTime, UNIX_EPOCH};

        let root = std::env::temp_dir().join(format!(
            "orca-xattr-version-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let path = root.join("note.md");
        let set_mtime = |path: &Path, mtime: SystemTime| {
            File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_times(FileTimes::new().set_modified(mtime))
                .unwrap();
        };
        fs::write(&path, "before").unwrap();
        set_mtime(
            &path,
            UNIX_EPOCH + Duration::new(1_700_000_000, 123_456_789),
        );
        let mut versions = MacosPathCache::new(4);
        let data = EventKind::Modify(ModifyKind::Data(DataChange::Content));
        assert!(matches!(
            probe_path_fs(&path, false, &data, &mut versions),
            PathProbe::Exists { .. }
        ));
        let before = fs::metadata(&path).unwrap().modified().unwrap();
        assert!(Command::new("/usr/bin/xattr")
            .args(["-w", "com.orca.watcher-test", "synced"])
            .arg(&path)
            .status()
            .unwrap()
            .success());
        assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), before);
        assert_eq!(fs::read_to_string(&path).unwrap(), "before");
        for kind in [
            EventKind::Modify(ModifyKind::Metadata(notify::event::MetadataKind::Extended)),
            EventKind::Modify(ModifyKind::Metadata(notify::event::MetadataKind::Any)),
            EventKind::Modify(ModifyKind::Name(RenameMode::Any)),
            EventKind::Remove(notify::event::RemoveKind::File),
            data,
            EventKind::Create(CreateKind::File),
        ] {
            assert_eq!(
                probe_path_fs(&path, false, &kind, &mut versions),
                PathProbe::Unchanged
            );
        }
        assert_eq!(
            normalize_event_kind_no_stat(
                &EventKind::Modify(ModifyKind::Metadata(notify::event::MetadataKind::Extended)),
                0,
                1,
            ),
            None
        );
        assert_eq!(
            normalize_event_kind_no_stat(
                &EventKind::Modify(ModifyKind::Metadata(notify::event::MetadataKind::Other)),
                0,
                1,
            ),
            None
        );
        fs::write(&path, "edited").unwrap();
        assert!(matches!(
            probe_path_fs(&path, false, &data, &mut versions),
            PathProbe::Exists { .. }
        ));
        fs::set_permissions(&path, Permissions::from_mode(0o700)).unwrap();
        assert!(matches!(
            probe_path_fs(&path, false, &data, &mut versions),
            PathProbe::Exists { .. }
        ));
        // Real rename away + back delivers both sides even with unchanged metadata.
        let rename = EventKind::Modify(ModifyKind::Name(RenameMode::Any));
        let moved = root.join("moved.md");
        fs::rename(&path, &moved).unwrap();
        assert_eq!(
            probe_path_fs(&path, false, &rename, &mut versions),
            PathProbe::NotFound
        );
        assert!(matches!(
            probe_path_fs(&moved, false, &rename, &mut versions),
            PathProbe::Exists { .. }
        ));
        fs::rename(&moved, &path).unwrap();
        assert!(matches!(
            probe_path_fs(&path, false, &rename, &mut versions),
            PathProbe::Exists { .. }
        ));
        // Sticky ItemRenamed echo after xattr on the renamed file is suppressed.
        assert_eq!(
            probe_path_fs(&path, false, &rename, &mut versions),
            PathProbe::Unchanged
        );
        let previous = fs::metadata(&path).unwrap();
        let replacement = root.join("replacement.md");
        fs::write(&replacement, "atomic").unwrap();
        set_mtime(&replacement, previous.modified().unwrap());
        fs::set_permissions(&replacement, previous.permissions()).unwrap();
        fs::rename(&replacement, &path).unwrap();
        assert!(matches!(
            probe_path_fs(&path, false, &rename, &mut versions),
            PathProbe::Exists { .. }
        ));
        assert_eq!(
            probe_path_fs(&path, false, &rename, &mut versions),
            PathProbe::Unchanged
        );
        set_mtime(&path, UNIX_EPOCH + Duration::from_secs(1_700_000_000));
        assert!(matches!(
            probe_path_fs(&path, false, &data, &mut versions),
            PathProbe::Exists { .. }
        ));
        assert!(matches!(
            probe_path_fs(&path, false, &data, &mut versions),
            PathProbe::Exists { .. }
        ));
        fs::remove_file(&path).unwrap();
        assert_eq!(
            probe_path_fs(&path, false, &data, &mut versions),
            PathProbe::NotFound
        );
        fs::remove_dir(&root).unwrap();
    }

    #[test]
    fn excluded_paths_are_never_probed_before_filtering() {
        let root = PathBuf::from("/repo");
        let opts = WatcherSubscribeOptions {
            ignore: vec!["node_modules".into()],
            ignore_paths: vec!["/repo/Excluded".into()],
            ignore_globs: vec![r".*\.tmp$".into()],
            mode: Some("recursive".into()),
            ..Default::default()
        };
        let filter = WatchFilter::new(root.clone(), &opts).unwrap();
        let canonical_root = filter.root().to_path_buf();
        let root_id = Mutex::new(Some((1, 1)));

        let excluded_paths = [
            canonical_root.join("node_modules/pkg/index.js"),
            canonical_root.join("Excluded/secret.txt"),
            canonical_root.join("src/temp.tmp"),
        ];
        let event_kinds = [
            EventKind::Create(CreateKind::File),
            EventKind::Modify(ModifyKind::Data(DataChange::Content)),
            EventKind::Modify(ModifyKind::Name(RenameMode::Any)),
            EventKind::Remove(RemoveKind::File),
        ];

        let mut probed: Vec<PathBuf> = Vec::new();
        let mut emitted: Vec<BatchItem> = Vec::new();
        for path in &excluded_paths {
            for kind in &event_kinds {
                let root_deleted = process_non_linux_event_path(
                    kind,
                    path,
                    0,
                    1,
                    &filter,
                    &canonical_root,
                    &root_id,
                    true,
                    &mut |p| {
                        probed.push(p.to_path_buf());
                        probe_exists(false)
                    },
                    &mut |item| emitted.push(item),
                );
                assert!(!root_deleted);
            }
        }
        assert!(
            probed.is_empty(),
            "excluded paths must never be probed: {probed:?}"
        );
        assert!(emitted.is_empty());

        // Allowed path is probed and emitted normally.
        let allowed = canonical_root.join("src/main.rs");
        let root_deleted = process_non_linux_event_path(
            &EventKind::Create(CreateKind::File),
            &allowed,
            0,
            1,
            &filter,
            &canonical_root,
            &root_id,
            true,
            &mut |p| {
                probed.push(p.to_path_buf());
                probe_exists(false)
            },
            &mut |item| emitted.push(item),
        );
        assert!(!root_deleted);
        assert_eq!(probed, vec![allowed]);
        assert_eq!(emitted.len(), 1);
    }

    #[test]
    fn macos_tcc_protected_library_paths_are_never_probed() {
        let Ok(home) = std::env::var("HOME") else {
            return;
        };
        let opts = WatcherSubscribeOptions {
            mode: Some("recursive".into()),
            ..Default::default()
        };
        let filter = WatchFilter::new(PathBuf::from(&home), &opts).unwrap();
        let canonical_home = filter.root().to_path_buf();
        let protected = canonical_home.join("Library/Containers/com.apple.mail/Data");
        let root_id = Mutex::new(Some((1, 1)));

        let mut probed = false;
        let mut emitted = false;
        let root_deleted = process_non_linux_event_path(
            &EventKind::Modify(ModifyKind::Name(RenameMode::Any)),
            &protected,
            0,
            1,
            &filter,
            &canonical_home,
            &root_id,
            true,
            &mut |_| {
                probed = true;
                probe_exists(true)
            },
            &mut |_| emitted = true,
        );
        assert!(!root_deleted);
        assert!(!probed, "TCC-protected path must not be lstat-probed");
        assert!(!emitted);
    }

    #[test]
    fn shallow_non_included_paths_are_not_probed_while_include_parents_are() {
        let root = PathBuf::from("/repo/.git");
        let opts = WatcherSubscribeOptions {
            mode: Some("shallow".into()),
            include: vec!["HEAD".into(), "logs/HEAD".into()],
            ..Default::default()
        };
        let filter = WatchFilter::new(root, &opts).unwrap();
        let canonical_root = filter.root().to_path_buf();
        let root_id = Mutex::new(Some((1, 1)));

        let mut probed: Vec<PathBuf> = Vec::new();
        let mut emitted: Vec<BatchItem> = Vec::new();

        // Non-included shallow path must not be probed.
        process_non_linux_event_path(
            &EventKind::Create(CreateKind::File),
            &canonical_root.join("objects/pack/foo"),
            0,
            1,
            &filter,
            &canonical_root,
            &root_id,
            false,
            &mut |p| {
                probed.push(p.to_path_buf());
                probe_exists(false)
            },
            &mut |item| emitted.push(item),
        );
        assert!(probed.is_empty());
        assert!(emitted.is_empty());

        let logs_dir = canonical_root.join("logs");
        process_non_linux_event_path(
            &EventKind::Create(CreateKind::Folder),
            &logs_dir,
            0,
            1,
            &filter,
            &canonical_root,
            &root_id,
            false,
            &mut |p| {
                probed.push(p.to_path_buf());
                probe_exists(true)
            },
            &mut |item| emitted.push(item),
        );
        assert_eq!(probed, vec![logs_dir]);
        assert!(emitted.is_empty());
    }
}

#[cfg(test)]
mod portable_tests {
    use super::*;

    #[test]
    fn seen_created_cache_fifo_evicts_oldest_without_clearing_recent() {
        let mut cache = SeenCreatedCache::new(4);
        for i in 0..4 {
            cache.insert(&format!("/p/{i}"), ());
        }
        // Inserting /p/4 evicts /p/0 while preserving /p/1, /p/2, /p/3 (no cliff wipe).
        cache.insert("/p/4", ());
        assert!(!cache.contains("/p/0"));
        assert!(cache.contains("/p/1"));
        assert!(cache.contains("/p/2"));
        assert!(cache.contains("/p/3"));
        assert!(cache.contains("/p/4"));

        // Removing and re-inserting uses generation tracking so stale FIFO entries never evict newer ones.
        cache.remove_subtree("/p/2");
        assert!(!cache.contains("/p/2"));
        cache.insert("/p/2", ());
        cache.insert("/p/5", ());
        assert!(cache.contains("/p/2"));
        assert!(cache.contains("/p/5"));
        assert_eq!(cache.len(), 4);

        cache.insert("/p/5/child", ());
        cache.remove("/p/5");
        assert!(!cache.contains("/p/5"));
        assert!(cache.contains("/p/5/child"));
    }

    #[test]
    fn fuzz_merge_event_coalescing_algebra() {
        let mut pending: HashMap<String, WatcherEvent> = HashMap::new();
        let kinds = ["create", "update", "delete"];
        let mut seed: u64 = 0xcafe_babe_1337_0001;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };

        for _ in 0..2_000 {
            let key = format!("/repo/f{}", next() % 16);
            let incoming = kinds[(next() as usize) % kinds.len()];
            let prev_kind = pending.get(&key).map(|e| e.kind);
            let expected = match (prev_kind, incoming) {
                (Some("create"), "update") => Some("create"),
                (Some("delete"), "update") => Some("delete"),
                (_, k) => Some(k),
            };
            merge_event(
                &mut pending,
                WatcherEvent {
                    kind: incoming,
                    path: key.clone(),
                    is_directory: None,
                },
            );
            assert_eq!(
                pending.get(&key).map(|e| e.kind),
                expected,
                "coalescing mismatch for ({prev_kind:?}, {incoming})"
            );
        }
    }

    #[test]
    fn overflow_set_as_queue_empties_still_reports() {
        use std::time::{SystemTime, UNIX_EPOCH};

        let root = std::env::temp_dir().join(format!(
            "orca-overflow-wake-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let filter =
            Arc::new(WatchFilter::new(root.clone(), &WatcherSubscribeOptions::default()).unwrap());

        #[cfg(target_os = "linux")]
        let (linux_state, reader_handle, backend_stop) = {
            let (unused_tx, _unused_rx) = mpsc::sync_channel::<BatchItem>(1);
            let backend_stop = Arc::new(AtomicBool::new(false));
            let (state, handle) = start_linux_inotify(
                1,
                filter.clone(),
                false,
                backend_stop.clone(),
                unused_tx,
                Arc::new(AtomicBool::new(false)),
                Arc::new(Mutex::new(None)),
            )
            .unwrap();
            (state, handle, backend_stop)
        };
        #[cfg(target_os = "windows")]
        let (win_state, shallow_dirty) = {
            let (unused_tx, _unused_rx) = mpsc::sync_channel::<BatchItem>(1);
            let shallow_dirty = Arc::new(AtomicBool::new(false));
            let state = WindowsWatcherState::start(
                filter.clone(),
                false,
                unused_tx,
                Arc::new(AtomicBool::new(false)),
                shallow_dirty.clone(),
                Arc::new(Mutex::new(None)),
            )
            .unwrap();
            (state, shallow_dirty)
        };

        // Repeat the non-terminal overflow race against the real send_bounded + run_coalescer
        // without any fatal_error/watch-error escape hatch: every emitted frame must be Overflow,
        // and any lost wake leaves overflow_pending latched while run_coalescer sleeps in recv().
        {
            let emitter = NdjsonEmitter::new_for_test();
            let gen_id = emitter.begin_subscription_generation(1);
            let (tx, rx) = mpsc::sync_channel::<BatchItem>(1);
            let stop = Arc::new(AtomicBool::new(false));
            let overflow_pending = Arc::new(AtomicBool::new(false));
            let fatal_error: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

            let cfg = CoalescerConfig {
                id: 1,
                gen_id,
                stop: stop.clone(),
                max_batch: 64,
                include_dir_meta: false,
                emitter: emitter.clone(),
                overflow_pending: overflow_pending.clone(),
                #[cfg(target_os = "windows")]
                shallow_dirty: shallow_dirty.clone(),
                fatal_error: fatal_error.clone(),
                #[cfg(target_os = "linux")]
                linux_state: linux_state.clone(),
                #[cfg(target_os = "windows")]
                win_state: win_state.clone(),
                filter: filter.clone(),
                canary: None,
            };

            let coalescer = thread::spawn(move || run_coalescer(rx, cfg));
            let mut observed_overflows = 0u64;
            for round in 0..4_000u64 {
                for _ in 0..(2 + round % 5) {
                    #[cfg(target_os = "macos")]
                    send_bounded(&tx, &overflow_pending, &fatal_error, BatchItem::Wake);
                    #[cfg(target_os = "linux")]
                    let _ = crate::linux_inotify::send_bounded(
                        &tx,
                        &overflow_pending,
                        &fatal_error,
                        &linux_state,
                        BatchItem::Wake,
                    );
                    #[cfg(target_os = "windows")]
                    crate::windows_watcher::send_bounded_win(
                        &tx,
                        &overflow_pending,
                        &shallow_dirty,
                        &fatal_error,
                        BatchItem::Wake,
                    );
                    for _ in 0..(round % 40) {
                        std::hint::spin_loop();
                    }
                }
                let deadline = Instant::now() + Duration::from_secs(1);
                while overflow_pending.load(Ordering::SeqCst) {
                    assert!(
                        Instant::now() < deadline,
                        "round {round}: coalescer slept through overflow after queue emptied"
                    );
                    std::hint::spin_loop();
                }
                while let Some(frame) = emitter.wait_for_frame(Duration::ZERO) {
                    assert!(
                        frame.contains("\"overflow\""),
                        "round {round}: expected only overflow frame, got: {frame}"
                    );
                    observed_overflows += 1;
                }
            }
            // Wait for any final in-flight overflow emitted just after overflow_pending cleared.
            if observed_overflows == 0 {
                let first = emitter.wait_for_frame(Duration::from_secs(2));
                assert!(
                    first.as_deref().is_some_and(|f| f.contains("\"overflow\"")),
                    "expected at least one overflow frame, got: {first:?}"
                );
                observed_overflows += 1;
            }
            assert!(
                observed_overflows > 0,
                "burst loop never triggered an overflow"
            );
            stop.store(true, Ordering::SeqCst);
            fence(Ordering::SeqCst);
            let _ = tx.try_send(BatchItem::Wake);
            coalescer.join().unwrap();
            drop(tx);
        }

        // Guard the `continue` at the end of the overflow block: if a second overflow arrives
        // while draining and its Wake is swallowed, the coalescer must re-check overflow_pending
        // before sleeping in idle recv().
        {
            let emitter = NdjsonEmitter::new_for_test();
            let gen_id = emitter.begin_subscription_generation(1);
            let (tx, rx) = mpsc::sync_channel::<BatchItem>(1);
            let stop = Arc::new(AtomicBool::new(false));
            let overflow_pending = Arc::new(AtomicBool::new(true));
            let fatal_error: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
            tx.try_send(BatchItem::Wake).unwrap();

            let cfg = CoalescerConfig {
                id: 1,
                gen_id,
                stop: stop.clone(),
                max_batch: 64,
                include_dir_meta: false,
                emitter: emitter.clone(),
                overflow_pending: overflow_pending.clone(),
                #[cfg(target_os = "windows")]
                shallow_dirty: shallow_dirty.clone(),
                fatal_error: fatal_error.clone(),
                #[cfg(target_os = "linux")]
                linux_state: linux_state.clone(),
                #[cfg(target_os = "windows")]
                win_state: win_state.clone(),
                filter: filter.clone(),
                canary: None,
            };

            let guard = fatal_error.lock().unwrap();
            let coalescer = thread::spawn(move || run_coalescer(rx, cfg));
            let first = emitter.wait_for_frame(Duration::from_secs(2));
            assert!(
                first.as_deref().is_some_and(|f| f.contains("\"overflow\"")),
                "first overflow missing: {first:?}"
            );
            overflow_pending.store(true, Ordering::SeqCst);
            drop(guard);

            let second = emitter.wait_for_frame(Duration::from_secs(2));
            assert!(
                second
                    .as_deref()
                    .is_some_and(|f| f.contains("\"overflow\"")),
                "coalescer slept through second overflow after drain: {second:?}"
            );
            stop.store(true, Ordering::SeqCst);
            let _ = tx.try_send(BatchItem::Wake);
            coalescer.join().unwrap();
            drop(tx);
        }

        #[cfg(target_os = "linux")]
        {
            backend_stop.store(true, Ordering::SeqCst);
            linux_state.wake();
            let _ = reader_handle.join();
        }
        #[cfg(target_os = "windows")]
        {
            let _ = win_state.stop_all(Duration::from_secs(2));
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}
