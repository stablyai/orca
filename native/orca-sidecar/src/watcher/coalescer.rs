#[cfg(not(target_os = "linux"))]
use super::directory_crawl::crawl_dir_tree;
use super::BatchItem;
use crate::canary::DeliveryCanary;
use crate::filter::WatchFilter;
#[cfg(target_os = "linux")]
use crate::linux_inotify::LinuxInotifyState;
#[cfg(any(target_os = "macos", test))]
use crate::macos_path_cache::MacosPathCache;
use crate::protocol::{NdjsonEmitter, WatcherEvent, WatcherToHostMessage};
#[cfg(target_os = "windows")]
use crate::windows_watcher::WindowsWatcherState;
use std::collections::HashMap;
use std::sync::atomic::{fence, AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

const COALESCE_WINDOW_MS: u64 = 50;
/// Bounds overflow channel draining to one channel capacity so a busy producer cannot starve Overflow delivery.
const MAX_OVERFLOW_DRAIN_ITEMS: usize = 8_192;
#[cfg(target_os = "macos")]
const MAX_TRACKED_CREATED_PATHS: usize = 16_384;
#[cfg(any(target_os = "macos", test))]
type SeenCreatedCache = MacosPathCache<()>;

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

pub(super) struct CoalescerConfig {
    pub(super) id: u64,
    pub(super) gen_id: u64,
    pub(super) stop: Arc<AtomicBool>,
    pub(super) max_batch: usize,
    pub(super) include_dir_meta: bool,
    pub(super) emitter: NdjsonEmitter,
    pub(super) overflow_pending: Arc<AtomicBool>,
    #[cfg(target_os = "windows")]
    pub(super) shallow_dirty: Arc<AtomicBool>,
    pub(super) fatal_error: Arc<Mutex<Option<String>>>,
    #[cfg(target_os = "linux")]
    pub(super) linux_state: Arc<LinuxInotifyState>,
    #[cfg(target_os = "windows")]
    pub(super) win_state: Arc<WindowsWatcherState>,
    pub(super) filter: Arc<WatchFilter>,
    pub(super) canary: Option<Arc<DeliveryCanary>>,
}

pub(super) fn run_coalescer(rx: mpsc::Receiver<BatchItem>, cfg: CoalescerConfig) {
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

#[cfg(test)]
mod portable_tests {
    #[cfg(target_os = "macos")]
    use super::super::send_bounded;
    use super::*;
    #[cfg(target_os = "linux")]
    use crate::linux_inotify::start_linux_inotify;
    use crate::protocol::WatcherSubscribeOptions;
    use std::thread;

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

        let make_cfg = |emitter: &NdjsonEmitter,
                        gen_id: u64,
                        stop: &Arc<AtomicBool>,
                        overflow_pending: &Arc<AtomicBool>,
                        fatal_error: &Arc<Mutex<Option<String>>>| {
            CoalescerConfig {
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
            }
        };

        // Block 1: force send_bounded to see Full while coalescer drains the 1-slot queue and
        // enters idle recv(). A single round may emit watch-error if producer wins fatal_error
        // first, so require at least one round to report overflow (never hanging in recv()).
        let mut overflow_rounds = 0u32;
        for round in 0..40 {
            let emitter = NdjsonEmitter::new_for_test();
            let gen_id = emitter.begin_subscription_generation(1);
            let (tx, rx) = mpsc::sync_channel::<BatchItem>(1);
            let stop = Arc::new(AtomicBool::new(false));
            let overflow_pending = Arc::new(AtomicBool::new(false));
            let fatal_error: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
            tx.try_send(BatchItem::Wake).unwrap();
            let cfg = make_cfg(&emitter, gen_id, &stop, &overflow_pending, &fatal_error);

            let guard = fatal_error.lock().unwrap();
            let coalescer = thread::spawn(move || run_coalescer(rx, cfg));
            thread::sleep(Duration::from_millis(2));
            let (p_tx, p_ov, p_err) = (tx.clone(), overflow_pending.clone(), fatal_error.clone());
            #[cfg(target_os = "linux")]
            let p_linux = linux_state.clone();
            #[cfg(target_os = "windows")]
            let p_dirty = shallow_dirty.clone();
            let producer = thread::spawn(move || {
                #[cfg(target_os = "macos")]
                send_bounded(&p_tx, &p_ov, &p_err, BatchItem::RootDeleted);
                #[cfg(target_os = "linux")]
                let _ = crate::linux_inotify::send_bounded(
                    &p_tx,
                    &p_ov,
                    &p_err,
                    &p_linux,
                    BatchItem::RootDeleted,
                );
                #[cfg(target_os = "windows")]
                crate::windows_watcher::send_bounded_win(
                    &p_tx,
                    &p_ov,
                    &p_dirty,
                    &p_err,
                    BatchItem::RootDeleted,
                );
            });
            thread::sleep(Duration::from_millis(2));
            drop(guard);
            producer.join().unwrap();

            let first = emitter.wait_for_frame(Duration::from_secs(2));
            if first.as_deref().is_some_and(|f| f.contains("\"overflow\"")) {
                overflow_rounds += 1;
            } else {
                assert!(
                    first
                        .as_deref()
                        .is_some_and(|f| f.contains("\"watch-error\"")),
                    "round {round}: coalescer slept through overflow after queue emptied: {first:?}"
                );
            }
            coalescer.join().unwrap();
            drop(tx);
        }
        assert!(overflow_rounds > 0, "no round took the overflow wake path");

        // Block 2: guard the `continue` at the end of the overflow block when a second overflow
        // arrives during drain and its Wake is swallowed.
        {
            let emitter = NdjsonEmitter::new_for_test();
            let gen_id = emitter.begin_subscription_generation(1);
            let (tx, rx) = mpsc::sync_channel::<BatchItem>(1);
            let stop = Arc::new(AtomicBool::new(false));
            let overflow_pending = Arc::new(AtomicBool::new(true));
            let fatal_error: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
            tx.try_send(BatchItem::Wake).unwrap();
            let cfg = make_cfg(&emitter, gen_id, &stop, &overflow_pending, &fatal_error);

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
