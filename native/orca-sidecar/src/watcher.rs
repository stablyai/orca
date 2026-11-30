use crate::filter::WatchFilter;
use crate::protocol::{
    HostToWatcherMessage, NdjsonEmitter, WatcherDeliveryOptions, WatcherEvent,
    WatcherSubscribeOptions, WatcherToHostMessage,
};
use notify::event::{ModifyKind, RenameMode};
use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::HashMap;
use std::io::{self, BufRead};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
#[cfg(target_os = "linux")]
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

const COALESCE_WINDOW_MS: u64 = 50;
const DEFAULT_MAX_EVENTS_PER_BATCH: usize = 2048;

struct ActiveSubscription {
    _watcher: RecommendedWatcher,
    stop: Arc<AtomicBool>,
}

enum BatchItem {
    Event(WatcherEvent),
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
                    prev.stop.store(true, Ordering::Release);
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
                    sub.stop.store(true, Ordering::Release);
                    drop(sub);
                }
                emitter.emit(&WatcherToHostMessage::Unsubscribed { id });
            }
        }
    }

    // Parent closed stdin: drop every watcher cleanly so Windows handles release before exit.
    for (_, sub) in subscriptions.drain() {
        sub.stop.store(true, Ordering::Release);
    }
    Ok(())
}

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

    // On Linux inotify, we dynamically register newly created non-ignored directories.
    #[cfg(target_os = "linux")]
    let dynamic_dirs: Arc<Mutex<Option<mpsc::Sender<PathBuf>>>> = Arc::new(Mutex::new(None));

    let cb_filter = filter.clone();
    let cb_root = root.clone();
    let cb_stop = stop.clone();
    let cb_tx = tx.clone();
    #[cfg(target_os = "linux")]
    let cb_dyn = dynamic_dirs.clone();

    let mut watcher = RecommendedWatcher::new(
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
            for path in &event.paths {
                if path == &cb_root && matches!(event.kind, EventKind::Remove(_)) {
                    let _ = cb_tx.send(BatchItem::RootDeleted);
                    return;
                }
                if !cb_filter.should_emit(path) {
                    continue;
                }
                let Some(kind) = normalize_event_kind(&event.kind, path) else {
                    continue;
                };
                #[cfg(target_os = "linux")]
                if kind == "create" && !cb_filter.is_shallow() && path.is_dir() {
                    if let Ok(guard) = cb_dyn.lock() {
                        if let Some(dir_tx) = guard.as_ref() {
                            let _ = dir_tx.send(path.clone());
                        }
                    }
                }
                let is_directory = if include_dir_meta {
                    if kind == "delete" {
                        None
                    } else {
                        std::fs::symlink_metadata(path)
                            .ok()
                            .map(|meta| meta.is_dir())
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

    register_watch_root(&mut watcher, &root, &filter)?;

    let worker_stop = stop.clone();
    thread::Builder::new()
        .name(format!("orca-watch-{id}"))
        .spawn(move || {
            run_coalescer(id, rx, worker_stop, max_batch, emitter);
        })
        .map_err(|err| err.to_string())?;

    Ok(ActiveSubscription {
        _watcher: watcher,
        stop,
    })
}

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
    #[cfg(target_os = "linux")]
    {
        for entry in walkdir::WalkDir::new(root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| e.depth() == 0 || !filter.is_ignored(e.path()))
        {
            if let Ok(ent) = entry {
                if ent.file_type().is_dir() {
                    let _ = watcher.watch(ent.path(), RecursiveMode::NonRecursive);
                }
            }
        }
        Ok(())
    }
    #[cfg(not(target_os = "linux"))]
    {
        watcher
            .watch(root, RecursiveMode::Recursive)
            .map_err(|err| err.to_string())
    }
}

fn normalize_event_kind(kind: &EventKind, path: &Path) -> Option<&'static str> {
    match kind {
        EventKind::Create(_) => Some("create"),
        EventKind::Remove(_) => Some("delete"),
        EventKind::Modify(ModifyKind::Name(RenameMode::From)) => Some("delete"),
        EventKind::Modify(ModifyKind::Name(RenameMode::To)) => Some("create"),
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

fn run_coalescer(
    id: u64,
    rx: mpsc::Receiver<BatchItem>,
    stop: Arc<AtomicBool>,
    max_batch: usize,
    emitter: NdjsonEmitter,
) {
    let window = Duration::from_millis(COALESCE_WINDOW_MS);
    let mut pending: HashMap<String, WatcherEvent> = HashMap::new();
    let mut flush_at: Option<Instant> = None;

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
                pending.insert(ev.path.clone(), ev);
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

fn flush_pending(id: u64, pending: &mut HashMap<String, WatcherEvent>, emitter: &NdjsonEmitter) {
    if pending.is_empty() {
        return;
    }
    let events: Vec<WatcherEvent> = pending.drain().map(|(_, ev)| ev).collect();
    emitter.emit(&WatcherToHostMessage::Events { id, events });
}
