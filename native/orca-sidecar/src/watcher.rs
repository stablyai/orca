#[cfg(not(target_os = "linux"))]
use crate::filter::canonicalize_clean;
use crate::filter::WatchFilter;
#[cfg(target_os = "linux")]
use crate::linux_inotify::{start_linux_inotify, LinuxInotifyState};
use crate::protocol::{
    HostToWatcherMessage, NdjsonEmitter, WatcherDeliveryOptions, WatcherEvent,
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
#[cfg(not(target_os = "linux"))]
use std::sync::Mutex;
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::{Duration, Instant};

const COALESCE_WINDOW_MS: u64 = 50;
const DEFAULT_MAX_EVENTS_PER_BATCH: usize = 2048;
#[cfg(target_os = "macos")]
const MAX_TRACKED_CREATED_PATHS: usize = 16_384;

struct ActiveSubscription {
    #[cfg(not(target_os = "linux"))]
    _watcher: Arc<Mutex<Option<RecommendedWatcher>>>,
    #[cfg(target_os = "linux")]
    _linux_state: Arc<LinuxInotifyState>,
    stop: Arc<AtomicBool>,
}

pub(crate) enum BatchItem {
    Event(WatcherEvent),
    CrawlNewDir(PathBuf),
    Overflow,
    RootDeleted,
}

pub fn run_watch_loop() -> io::Result<()> {
    let emitter = NdjsonEmitter::new();
    emitter.emit(&WatcherToHostMessage::DeliveryHealth { state: "healthy" });

    let mut subscriptions: HashMap<u64, ActiveSubscription> = HashMap::new();
    let stdin = io::stdin();
    for line in stdin.lock().lines() {
        let line = line?;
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
                if let Some(prev) = subscriptions.remove(&id) {
                    teardown_subscription(prev);
                }
                match start_subscription(id, PathBuf::from(dir), opts, delivery, emitter.clone()) {
                    Ok(sub) => {
                        subscriptions.insert(id, sub);
                        emitter.emit(&WatcherToHostMessage::Subscribed { id });
                    }
                    Err(message) => {
                        emitter.emit(&WatcherToHostMessage::SubscribeFailed { id, message });
                    }
                }
            }
            HostToWatcherMessage::Unsubscribe { id }
            | HostToWatcherMessage::CancelSubscribe { id } => {
                if let Some(sub) = subscriptions.remove(&id) {
                    teardown_subscription(sub);
                }
                emitter.emit(&WatcherToHostMessage::Unsubscribed { id });
            }
        }
    }

    // Parent closed stdin: drop every watcher cleanly so Windows handles release before exit.
    for (_, sub) in subscriptions.drain() {
        teardown_subscription(sub);
    }
    Ok(())
}

fn teardown_subscription(sub: ActiveSubscription) {
    sub.stop.store(true, Ordering::Release);
    #[cfg(not(target_os = "linux"))]
    if let Ok(mut guard) = sub._watcher.lock() {
        *guard = None;
    }
}

#[cfg(target_os = "linux")]
fn start_subscription(
    id: u64,
    root: PathBuf,
    opts: WatcherSubscribeOptions,
    delivery: WatcherDeliveryOptions,
    emitter: NdjsonEmitter,
) -> Result<ActiveSubscription, String> {
    if !root.exists() {
        return Err(format!("Watch directory does not exist: {}", root.display()));
    }
    let filter = Arc::new(WatchFilter::new(root, &opts));
    let stop = Arc::new(AtomicBool::new(false));
    let (tx, rx) = mpsc::channel::<BatchItem>();
    let include_dir_meta = delivery.include_directory_metadata;
    let max_batch = delivery
        .max_events_per_batch
        .unwrap_or(DEFAULT_MAX_EVENTS_PER_BATCH);

    let linux_state = start_linux_inotify(id, filter.clone(), include_dir_meta, stop.clone(), tx)?;
    let coalescer_cfg = CoalescerConfig {
        id,
        stop: stop.clone(),
        max_batch,
        include_dir_meta,
        emitter,
        linux_state: linux_state.clone(),
        filter,
    };
    thread::Builder::new()
        .name(format!("orca-watch-{id}"))
        .spawn(move || {
            run_coalescer(rx, coalescer_cfg);
        })
        .map_err(|err| err.to_string())?;

    Ok(ActiveSubscription {
        _linux_state: linux_state,
        stop,
    })
}

#[cfg(not(target_os = "linux"))]
fn start_subscription(
    id: u64,
    root: PathBuf,
    opts: WatcherSubscribeOptions,
    delivery: WatcherDeliveryOptions,
    emitter: NdjsonEmitter,
) -> Result<ActiveSubscription, String> {
    if !root.exists() {
        return Err(format!("Watch directory does not exist: {}", root.display()));
    }
    let filter = Arc::new(WatchFilter::new(root.clone(), &opts));
    let stop = Arc::new(AtomicBool::new(false));
    let (tx, rx) = mpsc::channel::<BatchItem>();

    let include_dir_meta = delivery.include_directory_metadata;
    let max_batch = delivery
        .max_events_per_batch
        .unwrap_or(DEFAULT_MAX_EVENTS_PER_BATCH);

    let cb_filter = filter.clone();
    let cb_root = canonicalize_clean(&root);
    let cb_stop = stop.clone();
    let cb_tx = tx.clone();

    let mut raw_watcher = RecommendedWatcher::new(
        move |res: notify::Result<Event>| {
            if cb_stop.load(Ordering::Acquire) {
                return;
            }
            let event = match res {
                Ok(ev) => ev,
                Err(_) => {
                    if !cb_root.exists() {
                        let _ = cb_tx.send(BatchItem::RootDeleted);
                    } else {
                        let _ = cb_tx.send(BatchItem::Overflow);
                    }
                    return;
                }
            };
            if event.need_rescan() {
                let _ = cb_tx.send(BatchItem::Overflow);
                return;
            }
            for (idx, path) in event.paths.iter().enumerate() {
                if path == &cb_root && matches!(event.kind, EventKind::Remove(_)) {
                    let _ = cb_tx.send(BatchItem::RootDeleted);
                    return;
                }
                if !cb_filter.should_emit(path) {
                    continue;
                }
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
                #[cfg(target_os = "macos")]
                let is_dir_now = meta.as_ref().is_some_and(|m| m.is_dir());
                #[cfg(not(target_os = "macos"))]
                let meta_for_dir = if kind == "delete" {
                    None
                } else {
                    std::fs::symlink_metadata(path).ok()
                };
                #[cfg(not(target_os = "macos"))]
                let is_dir_now = meta_for_dir.as_ref().is_some_and(|m| m.is_dir());
                if kind == "create" && !cb_filter.is_shallow() && is_dir_now {
                    let _ = cb_tx.send(BatchItem::CrawlNewDir(path.clone()));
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
                let _ = cb_tx.send(BatchItem::Event(WatcherEvent {
                    kind,
                    path: path.to_string_lossy().into_owned(),
                    is_directory,
                }));
            }
        },
        Config::default(),
    )
    .map_err(|err| err.to_string())?;

    // Watch the canonicalized root so notify emits paths matching WatchFilter (e.g. expanding Windows 8.3 short paths).
    register_watch_root(&mut raw_watcher, filter.root(), &filter)?;

    let shared_watcher = Arc::new(Mutex::new(Some(raw_watcher)));
    let coalescer_cfg = CoalescerConfig {
        id,
        stop: stop.clone(),
        max_batch,
        include_dir_meta,
        emitter,
        filter,
    };
    thread::Builder::new()
        .name(format!("orca-watch-{id}"))
        .spawn(move || {
            run_coalescer(rx, coalescer_cfg);
        })
        .map_err(|err| err.to_string())?;

    Ok(ActiveSubscription {
        _watcher: shared_watcher,
        stop,
    })
}

#[cfg(not(target_os = "linux"))]
fn register_watch_root(
    watcher: &mut RecommendedWatcher,
    root: &Path,
    filter: &WatchFilter,
) -> Result<(), String> {
    if filter.is_shallow() {
        return watcher
            .watch(root, RecursiveMode::NonRecursive)
            .map_err(|err| err.to_string());
    }
    watcher
        .watch(root, RecursiveMode::Recursive)
        .map_err(|err| err.to_string())
}

#[cfg(not(target_os = "linux"))]
fn crawl_dir_tree(
    start: &Path,
    filter: &WatchFilter,
    include_dir_meta: bool,
    max_synthesized: usize,
    synthesized: &mut Vec<WatcherEvent>,
) -> Result<(), String> {
    for entry in walkdir::WalkDir::new(start)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| e.depth() == 0 || !filter.is_ignored(e.path()))
    {
        let Ok(ent) = entry else {
            continue;
        };
        let is_dir = ent.file_type().is_dir();
        if ent.depth() >= 1 && filter.should_emit(ent.path()) {
            if synthesized.len() >= max_synthesized {
                return Err("synthesized directory crawl exceeded max_events_per_batch".into());
            }
            synthesized.push(WatcherEvent {
                kind: "create",
                path: ent.path().to_string_lossy().into_owned(),
                is_directory: if include_dir_meta { Some(is_dir) } else { None },
            });
        }
    }
    Ok(())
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
            if path.exists() {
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
    #[cfg(target_os = "linux")]
    linux_state: Arc<LinuxInotifyState>,
    filter: Arc<WatchFilter>,
}

fn run_coalescer(rx: mpsc::Receiver<BatchItem>, cfg: CoalescerConfig) {
    let CoalescerConfig {
        id,
        stop,
        max_batch,
        include_dir_meta,
        emitter,
        #[cfg(target_os = "linux")]
        linux_state,
        filter,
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
        let item = match flush_at {
            Some(deadline) => {
                let remaining = deadline.saturating_duration_since(Instant::now());
                match rx.recv_timeout(remaining) {
                    Ok(ev) => Some(ev),
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        #[cfg(target_os = "macos")]
                        flush_pending_macos(id, &mut pending, &mut seen_created, &emitter);
                        #[cfg(not(target_os = "macos"))]
                        flush_pending(id, &mut pending, &emitter);
                        flush_at = None;
                        continue;
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                }
            }
            None => match rx.recv() {
                Ok(ev) => Some(ev),
                Err(_) => return,
            },
        };
        match item {
            Some(BatchItem::CrawlNewDir(dir)) => {
                let mut synthesized = Vec::new();
                #[cfg(target_os = "linux")]
                let crawl_result = linux_state.register_tree(
                    &dir,
                    &filter,
                    include_dir_meta,
                    max_batch.saturating_add(1),
                    Some(&mut synthesized),
                );
                #[cfg(not(target_os = "linux"))]
                let crawl_result = crawl_dir_tree(
                    &dir,
                    &filter,
                    include_dir_meta,
                    max_batch.saturating_add(1),
                    &mut synthesized,
                );
                if crawl_result.is_err() {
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
                pending.clear();
                flush_at = None;
                emitter.emit(&WatcherToHostMessage::WatchError {
                    id,
                    message: "File watcher root was deleted".into(),
                });
            }
            Some(BatchItem::Overflow) => {
                pending.clear();
                flush_at = None;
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
fn flush_pending(id: u64, pending: &mut HashMap<String, WatcherEvent>, emitter: &NdjsonEmitter) {
    if pending.is_empty() {
        return;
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
) {
    if pending.is_empty() {
        return;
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
                } else if seen_created.len() < MAX_TRACKED_CREATED_PATHS {
                    seen_created.insert(ev.path.clone());
                }
            }
            ev
        })
        .collect();
    emitter.emit(&WatcherToHostMessage::Events { id, events });
}
