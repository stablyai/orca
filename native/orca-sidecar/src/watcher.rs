use crate::canary::DeliveryCanary;
#[cfg(not(target_os = "linux"))]
use crate::filter::paths_equal_clean;
use crate::filter::WatchFilter;
#[cfg(target_os = "linux")]
use crate::linux_inotify::{start_linux_inotify, LinuxInotifyState};
use crate::protocol::{
    DeliveryHealthState, HostToWatcherMessage, NdjsonEmitter, WatcherDeliveryOptions, WatcherEvent,
    WatcherSubscribeOptions, WatcherToHostMessage,
};
#[cfg(not(target_os = "linux"))]
use notify::event::{ModifyKind, RenameMode};
#[cfg(not(target_os = "linux"))]
use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::HashMap;
#[cfg(target_os = "macos")]
use std::collections::HashSet;
use std::io::{self, BufRead};
#[cfg(not(target_os = "linux"))]
use std::path::Path;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const COALESCE_WINDOW_MS: u64 = 50;
const DEFAULT_MAX_EVENTS_PER_BATCH: usize = 5000;
#[cfg(target_os = "macos")]
const MAX_TRACKED_CREATED_PATHS: usize = 16_384;

struct ActiveSubscription {
    #[cfg(not(target_os = "linux"))]
    watcher: Arc<Mutex<Option<RecommendedWatcher>>>,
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
    #[cfg(not(target_os = "linux"))]
    WatchShallowParent(PathBuf),
    Overflow,
    RootDeleted,
    WatchError(String),
}

pub fn run_watch_loop() -> io::Result<()> {
    let emitter = NdjsonEmitter::new();
    let canary = DeliveryCanary::start(emitter.clone()).map(Arc::new);
    if canary.is_none() {
        // Standalone CLI/test mode without ORCA_WATCHER_CANARY_DIR reports ready immediately.
        emitter.set_canary_health(DeliveryHealthState::Healthy);
    }

    let subscriptions: Arc<Mutex<HashMap<u64, ActiveSubscription>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let in_flight: Arc<Mutex<HashMap<u64, Arc<AtomicBool>>>> =
        Arc::new(Mutex::new(HashMap::new()));

    let stdin = io::stdin();
    for line in stdin.lock().lines() {
        let line = line?;
        if emitter.is_closed() {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let msg: HostToWatcherMessage = match serde_json::from_str(trimmed) {
            Ok(parsed) => parsed,
            Err(err) => {
                eprintln!("[orca-sidecar] invalid message: {err}");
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
                emitter.emit(&WatcherToHostMessage::SubscribeStarted { id });
                if let Ok(mut subs) = subscriptions.lock() {
                    if let Some(prev) = subs.remove(&id) {
                        drop(subs);
                        if let Some(c) = &canary {
                            c.note_subscription_removed();
                        }
                        teardown_subscription(prev);
                    }
                }
                let cancel = Arc::new(AtomicBool::new(false));
                if let Ok(mut active) = in_flight.lock() {
                    if let Some(prev_cancel) = active.insert(id, cancel.clone()) {
                        prev_cancel.store(true, Ordering::Release);
                    }
                }
                let subs_ref = subscriptions.clone();
                let in_flight_ref = in_flight.clone();
                let emitter_ref = emitter.clone();
                let canary_ref = canary.clone();
                let spawn_res = thread::Builder::new()
                    .name(format!("orca-sub-{id}"))
                    .spawn(move || {
                        let res = start_subscription(
                            id,
                            PathBuf::from(dir),
                            opts,
                            delivery,
                            emitter_ref.clone(),
                            cancel.clone(),
                            canary_ref.clone(),
                        );
                        if let Ok(mut active) = in_flight_ref.lock() {
                            if active.get(&id).is_some_and(|c| Arc::ptr_eq(c, &cancel)) {
                                active.remove(&id);
                            }
                        }
                        match res {
                            Ok(sub) => {
                                let (cancelled_after_insert, displaced, count_delta) =
                                    if let Ok(mut subs) = subs_ref.lock() {
                                        if cancel.load(Ordering::Acquire) {
                                            (true, Some(sub), 0i8)
                                        } else {
                                            let prev = subs.insert(id, sub);
                                            // Re-check cancel under the lock so a concurrent Unsubscribe
                                            // cannot race between the initial check and subs.insert.
                                            if cancel.load(Ordering::Acquire) {
                                                let inserted = subs.remove(&id);
                                                let delta = if prev.is_some() { -1 } else { 0 };
                                                if let Some(p) = prev {
                                                    drop(subs);
                                                    teardown_subscription(p);
                                                }
                                                (true, inserted, delta)
                                            } else {
                                                let delta = if prev.is_none() { 1 } else { 0 };
                                                (false, prev, delta)
                                            }
                                        }
                                    } else {
                                        (true, Some(sub), 0)
                                    };
                                if let Some(to_drop) = displaced {
                                    teardown_subscription(to_drop);
                                }
                                if let Some(c) = &canary_ref {
                                    if count_delta > 0 {
                                        c.note_subscription_added();
                                    } else if count_delta < 0 {
                                        c.note_subscription_removed();
                                    }
                                }
                                if !cancelled_after_insert {
                                    emitter_ref.emit(&WatcherToHostMessage::Subscribed { id });
                                }
                            }
                            Err(message) => {
                                if !cancel.load(Ordering::Acquire) {
                                    emitter_ref
                                        .emit(&WatcherToHostMessage::SubscribeFailed { id, message });
                                }
                            }
                        }
                    });
                if let Err(err) = spawn_res {
                    if let Ok(mut active) = in_flight.lock() {
                        active.remove(&id);
                    }
                    emitter.emit(&WatcherToHostMessage::SubscribeFailed {
                        id,
                        message: err.to_string(),
                    });
                }
            }
            HostToWatcherMessage::Unsubscribe { id } => {
                if let Ok(mut active) = in_flight.lock() {
                    if let Some(cancel) = active.remove(&id) {
                        cancel.store(true, Ordering::Release);
                    }
                }
                let removed = subscriptions.lock().ok().and_then(|mut s| s.remove(&id));
                if let Some(sub) = removed {
                    if let Some(c) = &canary {
                        c.note_subscription_removed();
                    }
                    teardown_subscription(sub);
                }
                emitter.emit(&WatcherToHostMessage::Unsubscribed { id });
            }
            HostToWatcherMessage::CancelSubscribe { id } => {
                let was_in_flight = if let Ok(mut active) = in_flight.lock() {
                    if let Some(cancel) = active.remove(&id) {
                        cancel.store(true, Ordering::Release);
                        true
                    } else {
                        false
                    }
                } else {
                    false
                };
                let removed = subscriptions.lock().ok().and_then(|mut s| s.remove(&id));
                if let Some(sub) = removed {
                    if let Some(c) = &canary {
                        c.note_subscription_removed();
                    }
                    teardown_subscription(sub);
                }
                if was_in_flight {
                    emitter.emit(&WatcherToHostMessage::CancelRequiresRestart { id });
                } else {
                    emitter.emit(&WatcherToHostMessage::Unsubscribed { id });
                }
            }
        }
    }

    // Parent closed stdin: cancel in-flight setups and drop every watcher cleanly before exit.
    if let Ok(mut active) = in_flight.lock() {
        for (_, cancel) in active.drain() {
            cancel.store(true, Ordering::Release);
        }
    }
    if let Ok(mut subs) = subscriptions.lock() {
        let drained: Vec<ActiveSubscription> = subs.drain().map(|(_, s)| s).collect();
        drop(subs);
        for sub in drained {
            teardown_subscription(sub);
        }
    }
    if let Some(c) = &canary {
        c.shutdown();
    }
    emitter.shutdown();
    Ok(())
}

fn teardown_subscription(mut sub: ActiveSubscription) {
    sub.stop.store(true, Ordering::Release);
    #[cfg(not(target_os = "linux"))]
    if let Ok(mut guard) = sub.watcher.lock() {
        *guard = None;
    }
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
}

#[cfg(target_os = "linux")]
fn start_subscription(
    id: u64,
    root: PathBuf,
    opts: WatcherSubscribeOptions,
    delivery: WatcherDeliveryOptions,
    emitter: NdjsonEmitter,
    stop: Arc<AtomicBool>,
    canary: Option<Arc<DeliveryCanary>>,
) -> Result<ActiveSubscription, String> {
    if !root.exists() {
        return Err(format!("Watch directory does not exist: {}", root.display()));
    }
    let filter = Arc::new(WatchFilter::new(root, &opts));
    let include_dir_meta = delivery.include_directory_metadata;
    let max_batch = delivery
        .max_events_per_batch
        .unwrap_or(DEFAULT_MAX_EVENTS_PER_BATCH);
    let queue_cap = max_batch.saturating_mul(2).clamp(256, 8192);
    let (tx, rx) = mpsc::sync_channel::<BatchItem>(queue_cap);
    let overflow_pending = Arc::new(AtomicBool::new(false));

    let (linux_state, reader_handle) = start_linux_inotify(
        id,
        filter.clone(),
        include_dir_meta,
        stop.clone(),
        tx,
        overflow_pending.clone(),
    )?;
    let coalescer_cfg = CoalescerConfig {
        id,
        stop: stop.clone(),
        max_batch,
        include_dir_meta,
        emitter,
        overflow_pending,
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

#[cfg(not(target_os = "linux"))]
fn send_bounded(
    tx: &mpsc::SyncSender<BatchItem>,
    overflow_pending: &AtomicBool,
    item: BatchItem,
) {
    if let Err(mpsc::TrySendError::Full(_)) = tx.try_send(item) {
        overflow_pending.store(true, Ordering::Release);
    }
}

#[cfg(not(target_os = "linux"))]
fn start_subscription(
    id: u64,
    root: PathBuf,
    opts: WatcherSubscribeOptions,
    delivery: WatcherDeliveryOptions,
    emitter: NdjsonEmitter,
    stop: Arc<AtomicBool>,
    canary: Option<Arc<DeliveryCanary>>,
) -> Result<ActiveSubscription, String> {
    if !root.exists() {
        return Err(format!("Watch directory does not exist: {}", root.display()));
    }
    let filter = Arc::new(WatchFilter::new(root, &opts));
    let include_dir_meta = delivery.include_directory_metadata;
    let max_batch = delivery
        .max_events_per_batch
        .unwrap_or(DEFAULT_MAX_EVENTS_PER_BATCH);
    let queue_cap = max_batch.saturating_mul(2).clamp(256, 8192);
    let (tx, rx) = mpsc::sync_channel::<BatchItem>(queue_cap);
    let overflow_pending = Arc::new(AtomicBool::new(false));

    let cb_filter = filter.clone();
    let cb_root = filter.root().to_path_buf();
    let cb_stop = stop.clone();
    let cb_tx = tx.clone();
    let cb_overflow = overflow_pending.clone();

    let mut raw_watcher = RecommendedWatcher::new(
        move |res: notify::Result<Event>| {
            if cb_stop.load(Ordering::Acquire) {
                return;
            }
            let event = match res {
                Ok(ev) => ev,
                Err(err) => {
                    if !cb_root.exists() {
                        send_bounded(&cb_tx, &cb_overflow, BatchItem::RootDeleted);
                    } else if matches!(err.kind, notify::ErrorKind::MaxFilesWatch) {
                        send_bounded(
                            &cb_tx,
                            &cb_overflow,
                            BatchItem::WatchError(err.to_string()),
                        );
                    } else {
                        send_bounded(&cb_tx, &cb_overflow, BatchItem::Overflow);
                    }
                    return;
                }
            };
            if event.need_rescan() {
                send_bounded(&cb_tx, &cb_overflow, BatchItem::Overflow);
                return;
            }
            for (idx, path) in event.paths.iter().enumerate() {
                #[allow(unused_mut)]
                let Some(mut kind) =
                    normalize_event_kind(&event.kind, path, idx, event.paths.len())
                else {
                    continue;
                };
                #[cfg(target_os = "macos")]
                let meta = std::fs::symlink_metadata(path).ok();
                #[cfg(target_os = "macos")]
                {
                    // macOS FSEvents bitwise-ORs historical flags (Created|Modified|Removed);
                    // lstat is the ground truth for whether the path currently exists.
                    if meta.is_none() {
                        kind = "delete";
                    } else if kind == "delete" {
                        kind = "update";
                    }
                }
                if paths_equal_clean(path, &cb_root) {
                    if kind == "delete" {
                        send_bounded(&cb_tx, &cb_overflow, BatchItem::RootDeleted);
                        return;
                    }
                    continue;
                }
                #[cfg(target_os = "macos")]
                let is_dir_now = meta.as_ref().is_some_and(|m| m.is_dir());
                #[cfg(not(target_os = "macos"))]
                let is_dir_now = if kind != "delete"
                    && (include_dir_meta
                        || (kind == "create"
                            && (!cb_filter.is_shallow()
                                || cb_filter.is_shallow_include_parent(path))))
                {
                    std::fs::symlink_metadata(path)
                        .ok()
                        .is_some_and(|m| m.is_dir())
                } else {
                    false
                };
                if kind == "create" && is_dir_now && cb_filter.is_shallow_include_parent(path) {
                    send_bounded(
                        &cb_tx,
                        &cb_overflow,
                        BatchItem::WatchShallowParent(path.clone()),
                    );
                }
                if !cb_filter.should_emit(path) {
                    continue;
                }
                if kind == "create" && !cb_filter.is_shallow() && is_dir_now {
                    send_bounded(&cb_tx, &cb_overflow, BatchItem::CrawlNewDir(path.clone()));
                }
                let is_directory = if include_dir_meta {
                    if kind == "delete" {
                        None
                    } else {
                        Some(is_dir_now)
                    }
                } else {
                    None
                };
                send_bounded(
                    &cb_tx,
                    &cb_overflow,
                    BatchItem::Event(WatcherEvent {
                        kind,
                        path: path.to_string_lossy().into_owned(),
                        is_directory,
                    }),
                );
            }
        },
        Config::default(),
    )
    .map_err(|err| err.to_string())?;

    register_watch_root(&mut raw_watcher, &filter)?;

    let shared_watcher = Arc::new(Mutex::new(Some(raw_watcher)));
    let coalescer_cfg = CoalescerConfig {
        id,
        stop: stop.clone(),
        max_batch,
        include_dir_meta,
        emitter,
        overflow_pending,
        watcher: shared_watcher.clone(),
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
        watcher: shared_watcher,
        coalescer_handle: Some(coalescer_handle),
        stop,
    })
}

#[cfg(not(target_os = "linux"))]
fn register_watch_root(watcher: &mut RecommendedWatcher, filter: &WatchFilter) -> Result<(), String> {
    if filter.is_shallow() {
        for (idx, dir) in filter.shallow_watch_dirs().into_iter().enumerate() {
            if let Err(err) = watcher.watch(&dir, RecursiveMode::NonRecursive) {
                if idx == 0 {
                    return Err(err.to_string());
                }
            }
        }
        return Ok(());
    }
    watcher
        .watch(filter.root(), RecursiveMode::Recursive)
        .map_err(|err| err.to_string())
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
    for entry in walkdir::WalkDir::new(start)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| e.depth() == 0 || !filter.is_ignored(e.path()))
    {
        if stop.load(Ordering::Acquire) {
            return false;
        }
        let Ok(ent) = entry else {
            continue;
        };
        let is_dir = ent.file_type().is_dir();
        if ent.depth() >= 1 && filter.should_emit(ent.path()) {
            if synthesized.len() >= max_synthesized {
                synthesized.clear();
                return true;
            }
            synthesized.push(WatcherEvent {
                kind: "create",
                path: ent.path().to_string_lossy().into_owned(),
                is_directory: if include_dir_meta { Some(is_dir) } else { None },
            });
        }
    }
    false
}

#[cfg(not(target_os = "linux"))]
fn normalize_event_kind(
    kind: &EventKind,
    path: &Path,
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
        EventKind::Modify(ModifyKind::Name(_)) => {
            if std::fs::symlink_metadata(path).is_ok() {
                Some("create")
            } else {
                Some("delete")
            }
        }
        EventKind::Modify(_) => Some("update"),
        _ => None,
    }
}

fn merge_event(pending: &mut HashMap<String, WatcherEvent>, ev: WatcherEvent) {
    if let Some(existing) = pending.get_mut(&ev.path) {
        // Preserve `create` when an immediate `update` lands in the same coalescing window.
        if existing.kind == "create" && ev.kind == "update" {
            if ev.is_directory.is_some() {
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
    stop: Arc<AtomicBool>,
    max_batch: usize,
    include_dir_meta: bool,
    emitter: NdjsonEmitter,
    overflow_pending: Arc<AtomicBool>,
    #[cfg(target_os = "linux")]
    linux_state: Arc<LinuxInotifyState>,
    #[cfg(not(target_os = "linux"))]
    watcher: Arc<Mutex<Option<RecommendedWatcher>>>,
    filter: Arc<WatchFilter>,
    canary: Option<Arc<DeliveryCanary>>,
}

fn run_coalescer(rx: mpsc::Receiver<BatchItem>, cfg: CoalescerConfig) {
    let CoalescerConfig {
        id,
        stop,
        max_batch,
        include_dir_meta,
        emitter,
        overflow_pending,
        #[cfg(target_os = "linux")]
        linux_state,
        #[cfg(not(target_os = "linux"))]
        watcher,
        filter,
        canary,
    } = cfg;
    let window = Duration::from_millis(COALESCE_WINDOW_MS);
    let mut pending: HashMap<String, WatcherEvent> = HashMap::new();
    let mut flush_at: Option<Instant> = None;
    #[cfg(target_os = "macos")]
    let mut seen_created: HashSet<String> = HashSet::new();

    loop {
        if stop.load(Ordering::Acquire) {
            return;
        }
        if overflow_pending.swap(false, Ordering::AcqRel) {
            pending.clear();
            flush_at = None;
            if let Some(c) = &canary {
                c.note_native_delivery();
            }
            emitter.emit(&WatcherToHostMessage::Overflow { id });
        }
        // Check deadline BEFORE recv_timeout so continuous writes can never starve a flush.
        if let Some(deadline) = flush_at {
            if Instant::now() >= deadline {
                #[cfg(target_os = "macos")]
                flush_pending_macos(
                    id,
                    &mut pending,
                    &mut seen_created,
                    &emitter,
                    canary.as_deref(),
                );
                #[cfg(not(target_os = "macos"))]
                flush_pending(id, &mut pending, &emitter, canary.as_deref());
                flush_at = None;
                continue;
            }
        }
        let item = match flush_at {
            Some(deadline) => {
                let remaining = deadline.saturating_duration_since(Instant::now());
                match rx.recv_timeout(remaining) {
                    Ok(ev) => Some(ev),
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        #[cfg(target_os = "macos")]
                        flush_pending_macos(
                            id,
                            &mut pending,
                            &mut seen_created,
                            &emitter,
                            canary.as_deref(),
                        );
                        #[cfg(not(target_os = "macos"))]
                        flush_pending(id, &mut pending, &emitter, canary.as_deref());
                        flush_at = None;
                        continue;
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                }
            }
            None => match rx.recv_timeout(Duration::from_millis(200)) {
                Ok(ev) => Some(ev),
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => return,
            },
        };
        if stop.load(Ordering::Acquire) {
            return;
        }
        match item {
            #[cfg(not(target_os = "linux"))]
            Some(BatchItem::WatchShallowParent(dir)) => {
                if let Ok(mut guard) = watcher.lock() {
                    if let Some(active) = guard.as_mut() {
                        let _ = active.watch(&dir, RecursiveMode::NonRecursive);
                    }
                }
            }
            Some(BatchItem::CrawlNewDir(dir)) => {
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
                    emitter.emit(&WatcherToHostMessage::WatchError { id, message });
                    return;
                }
                if overflowed {
                    pending.clear();
                    flush_at = None;
                    emitter.emit(&WatcherToHostMessage::Overflow { id });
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
                        emitter.emit(&WatcherToHostMessage::Overflow { id });
                    }
                }
            }
            Some(BatchItem::RootDeleted) => {
                #[cfg(target_os = "macos")]
                flush_pending_macos(
                    id,
                    &mut pending,
                    &mut seen_created,
                    &emitter,
                    canary.as_deref(),
                );
                #[cfg(not(target_os = "macos"))]
                flush_pending(id, &mut pending, &emitter, canary.as_deref());
                stop.store(true, Ordering::Release);
                emitter.emit(&WatcherToHostMessage::WatchError {
                    id,
                    message: "File watcher root was deleted".into(),
                });
                return;
            }
            Some(BatchItem::WatchError(message)) => {
                pending.clear();
                stop.store(true, Ordering::Release);
                emitter.emit(&WatcherToHostMessage::WatchError { id, message });
                return;
            }
            Some(BatchItem::Overflow) => {
                pending.clear();
                flush_at = None;
                if let Some(c) = &canary {
                    c.note_native_delivery();
                }
                emitter.emit(&WatcherToHostMessage::Overflow { id });
            }
            Some(BatchItem::Event(ev)) => {
                if flush_at.is_none() {
                    flush_at = Some(Instant::now() + window);
                }
                merge_event(&mut pending, ev);
                if pending.len() > max_batch {
                    pending.clear();
                    flush_at = None;
                    emitter.emit(&WatcherToHostMessage::Overflow { id });
                }
            }
            None => {}
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn flush_pending(
    id: u64,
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
    emitter.emit(&WatcherToHostMessage::Events { id, events });
}

#[cfg(target_os = "macos")]
fn flush_pending_macos(
    id: u64,
    pending: &mut HashMap<String, WatcherEvent>,
    seen_created: &mut HashSet<String>,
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
                seen_created.remove(&ev.path);
            } else if ev.kind == "create" {
                if seen_created.contains(&ev.path) {
                    ev.kind = "update";
                } else {
                    if seen_created.len() >= MAX_TRACKED_CREATED_PATHS {
                        seen_created.clear();
                    }
                    seen_created.insert(ev.path.clone());
                }
            }
            ev
        })
        .collect();
    emitter.emit(&WatcherToHostMessage::Events { id, events });
}
