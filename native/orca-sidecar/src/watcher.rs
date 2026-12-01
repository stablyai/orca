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
#[cfg(any(target_os = "macos", test))]
use std::collections::{HashSet, VecDeque};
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
/// Bounds overflow channel draining to one channel capacity so a busy producer cannot starve Overflow delivery.
const MAX_OVERFLOW_DRAIN_ITEMS: usize = 8_192;
#[cfg(target_os = "macos")]
const MAX_TRACKED_CREATED_PATHS: usize = 16_384;

/// Bounded FIFO cache for macOS sticky FSEvents `ItemCreated` suppression.
/// Evicts the oldest entry in O(1) amortized instead of clearing the entire set at capacity.
#[cfg(any(target_os = "macos", test))]
struct SeenCreatedCache {
    set: HashSet<String>,
    order: VecDeque<String>,
    cap: usize,
}

#[cfg(any(target_os = "macos", test))]
impl SeenCreatedCache {
    fn new(cap: usize) -> Self {
        Self {
            set: HashSet::new(),
            order: VecDeque::new(),
            cap: cap.max(1),
        }
    }

    fn contains(&self, path: &str) -> bool {
        self.set.contains(path)
    }

    fn insert(&mut self, path: String) {
        if self.set.contains(&path) {
            return;
        }
        while self.set.len() >= self.cap {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            self.set.remove(&oldest);
        }
        self.order.push_back(path.clone());
        self.set.insert(path);
    }

    fn remove(&mut self, path: &str) {
        self.set.remove(path);
        // Lazy-evict stale order entries when queue grows past 2x capacity.
        if self.order.len() > self.cap.saturating_mul(2) {
            self.order.retain(|p| self.set.contains(p));
        }
    }
}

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
                let root_deleted = process_non_linux_event_path(
                    &event.kind,
                    path,
                    idx,
                    event.paths.len(),
                    &cb_filter,
                    &cb_root,
                    include_dir_meta,
                    &mut |p| std::fs::symlink_metadata(p).ok().map(|m| m.is_dir()),
                    &mut |item| send_bounded(&cb_tx, &cb_overflow, item),
                );
                if root_deleted {
                    return;
                }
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
#[allow(clippy::too_many_arguments)]
fn process_non_linux_event_path<P, E>(
    event_kind: &EventKind,
    path: &Path,
    path_index: usize,
    path_count: usize,
    filter: &WatchFilter,
    root: &Path,
    include_dir_meta: bool,
    probe_is_dir: &mut P,
    emit: &mut E,
) -> bool
where
    P: FnMut(&Path) -> Option<bool>,
    E: FnMut(BatchItem),
{
    if paths_equal_clean(path, root) {
        let Some(mut kind) = normalize_event_kind_no_stat(event_kind, path_index, path_count)
        else {
            return false;
        };
        #[cfg(target_os = "macos")]
        {
            let meta_is_dir = probe_is_dir(path);
            if meta_is_dir.is_none() {
                kind = "delete";
            } else if kind == "delete" {
                kind = "update";
            } else if kind == "rename" {
                kind = "create";
            }
        }
        #[cfg(not(target_os = "macos"))]
        if kind == "rename" {
            kind = if probe_is_dir(path).is_some() {
                "create"
            } else {
                "delete"
            };
        }
        if kind == "delete" {
            emit(BatchItem::RootDeleted);
            return true;
        }
        return false;
    }

    // Apply exclusions purely on path strings before any lstat/filesystem probe.
    let should_emit = filter.should_emit(path);
    let is_shallow_parent =
        filter.is_shallow_include_parent(path) && (should_emit || !filter.is_ignored(path));
    if !should_emit && !is_shallow_parent {
        return false;
    }

    let Some(mut kind) = normalize_event_kind_no_stat(event_kind, path_index, path_count) else {
        return false;
    };

    #[cfg(target_os = "macos")]
    let is_dir_now = {
        let meta_is_dir = probe_is_dir(path);
        // macOS FSEvents bitwise-ORs historical flags (Created|Modified|Removed);
        // lstat is the ground truth for whether the path currently exists.
        if meta_is_dir.is_none() {
            kind = "delete";
        } else if kind == "delete" {
            kind = "update";
        } else if kind == "rename" {
            kind = "create";
        }
        meta_is_dir.unwrap_or(false)
    };
    #[cfg(not(target_os = "macos"))]
    let is_dir_now = {
        let mut probed: Option<Option<bool>> = None;
        if kind == "rename" {
            let res = probe_is_dir(path);
            probed = Some(res);
            kind = if res.is_some() { "create" } else { "delete" };
        }
        if kind != "delete"
            && (include_dir_meta
                || (kind == "create" && (!filter.is_shallow() || is_shallow_parent)))
        {
            probed.unwrap_or_else(|| probe_is_dir(path)).unwrap_or(false)
        } else {
            false
        }
    };

    if kind == "create" && is_dir_now && is_shallow_parent {
        emit(BatchItem::WatchShallowParent(path.to_path_buf()));
    }
    if !should_emit {
        return false;
    }
    if kind == "create" && !filter.is_shallow() && is_dir_now {
        emit(BatchItem::CrawlNewDir(path.to_path_buf()));
    }
    let is_directory = if include_dir_meta && kind != "delete" {
        Some(is_dir_now)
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

#[cfg(not(target_os = "linux"))]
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
    let mut seen_created = SeenCreatedCache::new(MAX_TRACKED_CREATED_PATHS);

    loop {
        if stop.load(Ordering::Acquire) {
            return;
        }
        if overflow_pending.swap(false, Ordering::AcqRel) {
            pending.clear();
            flush_at = None;
            #[cfg(target_os = "linux")]
            {
                // Drain at most one channel capacity of stale items so a live producer cannot
                // starve Overflow notification, while preserving watch recovery and fatal signals.
                for _ in 0..MAX_OVERFLOW_DRAIN_ITEMS {
                    let Ok(queued) = rx.try_recv() else {
                        break;
                    };
                    match queued {
                        BatchItem::CrawlNewDir(dir) => linux_state.defer_crawl_dir(dir),
                        BatchItem::Overflow => linux_state.request_full_rescan(),
                        BatchItem::RootDeleted => {
                            stop.store(true, Ordering::Release);
                            emitter.emit(&WatcherToHostMessage::WatchError {
                                id,
                                message: "File watcher root was deleted".into(),
                            });
                            return;
                        }
                        BatchItem::WatchError(message) => {
                            stop.store(true, Ordering::Release);
                            emitter.emit(&WatcherToHostMessage::WatchError { id, message });
                            return;
                        }
                        BatchItem::Event(_) => {}
                    }
                }
            }
            #[cfg(not(target_os = "linux"))]
            {
                // Drain at most one channel capacity of stale queued events after an overflow
                // while preserving fatal signals and shallow-parent watch registrations.
                for _ in 0..MAX_OVERFLOW_DRAIN_ITEMS {
                    let Ok(queued) = rx.try_recv() else {
                        break;
                    };
                    match queued {
                        BatchItem::WatchShallowParent(dir) => {
                            if let Ok(mut guard) = watcher.lock() {
                                if let Some(active) = guard.as_mut() {
                                    let _ = active.watch(&dir, RecursiveMode::NonRecursive);
                                    for sub in filter.shallow_watch_dirs() {
                                        if sub.starts_with(&dir) && sub != dir {
                                            let _ = active.watch(&sub, RecursiveMode::NonRecursive);
                                        }
                                    }
                                }
                            }
                        }
                        BatchItem::RootDeleted => {
                            stop.store(true, Ordering::Release);
                            emitter.emit(&WatcherToHostMessage::WatchError {
                                id,
                                message: "File watcher root was deleted".into(),
                            });
                            return;
                        }
                        BatchItem::WatchError(message) => {
                            stop.store(true, Ordering::Release);
                            emitter.emit(&WatcherToHostMessage::WatchError { id, message });
                            return;
                        }
                        BatchItem::Event(_) | BatchItem::CrawlNewDir(_) | BatchItem::Overflow => {}
                    }
                }
            }
            // Notify the host immediately BEFORE any Linux watch-tree recovery walk so overflow
            // reconciliation is never delayed behind an O(D+F) rescan.
            if let Some(c) = &canary {
                c.note_native_delivery();
            }
            emitter.emit(&WatcherToHostMessage::Overflow { id });
            #[cfg(target_os = "linux")]
            if let Err(message) = linux_state.recover_deferred_watches(&filter, &stop) {
                stop.store(true, Ordering::Release);
                emitter.emit(&WatcherToHostMessage::WatchError { id, message });
                return;
            }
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
                        for sub in filter.shallow_watch_dirs() {
                            if sub.starts_with(&dir) && sub != dir {
                                let _ = active.watch(&sub, RecursiveMode::NonRecursive);
                            }
                        }
                    }
                }
                // Synthesize create events for any included files already written in the race
                // window between mkdir and active.watch(NonRecursive).
                for existing_file in filter.existing_included_files_under(&dir) {
                    merge_event(
                        &mut pending,
                        WatcherEvent {
                            kind: "create",
                            path: existing_file.to_string_lossy().into_owned(),
                            is_directory: if include_dir_meta { Some(false) } else { None },
                        },
                    );
                    if flush_at.is_none() {
                        flush_at = Some(Instant::now() + Duration::from_millis(COALESCE_WINDOW_MS));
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
                #[cfg(target_os = "linux")]
                if let Err(message) = linux_state.recover_deferred_watches(&filter, &stop) {
                    stop.store(true, Ordering::Release);
                    emitter.emit(&WatcherToHostMessage::WatchError { id, message });
                    return;
                }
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
                seen_created.remove(&ev.path);
            } else if ev.kind == "create" {
                if seen_created.contains(&ev.path) {
                    ev.kind = "update";
                } else {
                    seen_created.insert(ev.path.clone());
                }
            }
            ev
        })
        .collect();
    emitter.emit(&WatcherToHostMessage::Events { id, events });
}

#[cfg(all(test, not(target_os = "linux")))]
mod tests {
    use super::*;
    use notify::event::{CreateKind, DataChange, RemoveKind};

    #[test]
    fn excluded_paths_are_never_probed_before_filtering() {
        let root = PathBuf::from("/repo");
        let opts = WatcherSubscribeOptions {
            ignore: vec!["node_modules".into()],
            ignore_paths: vec!["/repo/Excluded".into()],
            ignore_globs: vec![r"\.tmp$".into()],
            mode: Some("recursive".into()),
            include: vec![],
        };
        let filter = WatchFilter::new(root.clone(), &opts);
        let canonical_root = filter.root().to_path_buf();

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
                    true,
                    &mut |p| {
                        probed.push(p.to_path_buf());
                        Some(false)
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
            true,
            &mut |p| {
                probed.push(p.to_path_buf());
                Some(false)
            },
            &mut |item| emitted.push(item),
        );
        assert!(!root_deleted);
        assert_eq!(probed, vec![allowed]);
        assert_eq!(emitted.len(), 1);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_tcc_protected_library_paths_are_never_probed() {
        let Ok(home) = std::env::var("HOME") else {
            return;
        };
        let opts = WatcherSubscribeOptions {
            ignore: vec![],
            ignore_paths: vec![],
            ignore_globs: vec![],
            mode: Some("recursive".into()),
            include: vec![],
        };
        let filter = WatchFilter::new(PathBuf::from(&home), &opts);
        let canonical_home = filter.root().to_path_buf();
        let protected = canonical_home.join("Library/Containers/com.apple.mail/Data");

        let mut probed = false;
        let mut emitted = false;
        let root_deleted = process_non_linux_event_path(
            &EventKind::Modify(ModifyKind::Name(RenameMode::Any)),
            &protected,
            0,
            1,
            &filter,
            &canonical_home,
            true,
            &mut |_| {
                probed = true;
                Some(true)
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
            ignore: vec![],
            ignore_paths: vec![],
            ignore_globs: vec![],
            mode: Some("shallow".into()),
            include: vec!["HEAD".into(), "logs/HEAD".into()],
        };
        let filter = WatchFilter::new(root, &opts);
        let canonical_root = filter.root().to_path_buf();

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
            false,
            &mut |p| {
                probed.push(p.to_path_buf());
                Some(false)
            },
            &mut |item| emitted.push(item),
        );
        assert!(probed.is_empty());
        assert!(emitted.is_empty());

        // Shallow include parent dir is probed and emits WatchShallowParent (not Event).
        let logs_dir = canonical_root.join("logs");
        process_non_linux_event_path(
            &EventKind::Create(CreateKind::Folder),
            &logs_dir,
            0,
            1,
            &filter,
            &canonical_root,
            false,
            &mut |p| {
                probed.push(p.to_path_buf());
                Some(true)
            },
            &mut |item| emitted.push(item),
        );
        assert_eq!(probed, vec![logs_dir.clone()]);
        assert_eq!(emitted.len(), 1);
        assert!(matches!(emitted[0], BatchItem::WatchShallowParent(ref p) if p == &logs_dir));
    }
}

#[cfg(test)]
mod portable_tests {
    use super::*;

    #[test]
    fn seen_created_cache_fifo_evicts_oldest_without_clearing_recent() {
        let mut cache = SeenCreatedCache::new(4);
        for i in 0..4 {
            cache.insert(format!("/p/{i}"));
        }
        // Inserting /p/4 evicts /p/0 while preserving /p/1, /p/2, /p/3 (no cliff wipe).
        cache.insert("/p/4".into());
        assert!(!cache.contains("/p/0"));
        assert!(cache.contains("/p/1"));
        assert!(cache.contains("/p/2"));
        assert!(cache.contains("/p/3"));
        assert!(cache.contains("/p/4"));

        // Removing and re-inserting keeps capacity bounded.
        cache.remove("/p/2");
        assert!(!cache.contains("/p/2"));
        cache.insert("/p/5".into());
        assert!(cache.contains("/p/5"));
        assert_eq!(cache.set.len(), 4);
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
}
