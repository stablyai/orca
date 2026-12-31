use crate::filter::{paths_equal_clean, WatchFilter};
use crate::protocol::WatcherEvent;
use crate::watcher::BatchItem;
use std::collections::HashMap;
use std::ffi::c_void;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{fence, AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

pub(crate) const FILE_LIST_DIRECTORY: u32 = 0x0001;
const FILE_SHARE_ALL: u32 = 0x0000_0007;
const OPEN_EXISTING: u32 = 3;
const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
const INVALID_FILE_ATTRIBUTES: u32 = u32::MAX;
const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
const FILE_FLAG_OVERLAPPED: u32 = 0x4000_0000;
const INVALID_HANDLE_VALUE: *mut c_void = -1isize as *mut c_void;

pub(crate) const FILE_NOTIFY_FILTER: u32 = 0x0000_0001 // FILE_NAME
    | 0x0000_0002 // DIR_NAME
    | 0x0000_0004 // ATTRIBUTES
    | 0x0000_0008 // SIZE
    | 0x0000_0010 // LAST_WRITE
    | 0x0000_0040 // CREATION
    | 0x0000_0100; // SECURITY

const FILE_ACTION_ADDED: u32 = 1;
const FILE_ACTION_REMOVED: u32 = 2;
const FILE_ACTION_MODIFIED: u32 = 3;
const FILE_ACTION_RENAMED_OLD_NAME: u32 = 4;
const FILE_ACTION_RENAMED_NEW_NAME: u32 = 5;

const ERROR_FILE_NOT_FOUND: u32 = 2;
const ERROR_PATH_NOT_FOUND: u32 = 3;
const ERROR_ACCESS_DENIED: u32 = 5;
const ERROR_OPERATION_ABORTED: u32 = 995;
pub(crate) const ERROR_IO_PENDING: u32 = 997;
pub(crate) const ERROR_NOTIFY_ENUM_DIR: u32 = 1022;

pub(crate) const WAIT_OBJECT_0: u32 = 0;
pub(crate) const WAIT_TIMEOUT: u32 = 258;
pub(crate) const DIR_BUFFER_BYTES: usize = 64 * 1024;
const ROOT_IDLE_CHECK_MS: u32 = 1000;

#[repr(C)]
pub(crate) struct Overlapped {
    pub(crate) internal: usize,
    pub(crate) internal_high: usize,
    pub(crate) offset: u32,
    pub(crate) offset_high: u32,
    pub(crate) h_event: *mut c_void,
}

#[repr(C)]
struct ByHandleFileInformation {
    file_attributes: u32,
    creation_time: [u32; 2],
    last_access_time: [u32; 2],
    last_write_time: [u32; 2],
    volume_serial_number: u32,
    file_size_high: u32,
    file_size_low: u32,
    number_of_links: u32,
    file_index_high: u32,
    file_index_low: u32,
}

#[link(name = "kernel32")]
extern "system" {
    fn GetFileAttributesW(lp_file_name: *const u16) -> u32;
    fn CreateFileW(
        lp_file_name: *const u16,
        dw_desired_access: u32,
        dw_share_mode: u32,
        lp_security_attributes: *mut c_void,
        dw_creation_disposition: u32,
        dw_flags_and_attributes: u32,
        h_template_file: *mut c_void,
    ) -> *mut c_void;
    pub(crate) fn ReadDirectoryChangesW(
        h_directory: *mut c_void,
        lp_buffer: *mut c_void,
        n_buffer_length: u32,
        b_watch_subtree: i32,
        dw_notify_filter: u32,
        lp_bytes_returned: *mut u32,
        lp_overlapped: *mut Overlapped,
        lp_completion_routine: *mut c_void,
    ) -> i32;
    pub(crate) fn CreateEventW(
        lp_event_attributes: *mut c_void,
        b_manual_reset: i32,
        b_initial_state: i32,
        lp_name: *const u16,
    ) -> *mut c_void;
    pub(crate) fn SetEvent(h_event: *mut c_void) -> i32;
    pub(crate) fn ResetEvent(h_event: *mut c_void) -> i32;
    pub(crate) fn WaitForMultipleObjects(
        n_count: u32,
        lp_handles: *const *mut c_void,
        b_wait_all: i32,
        dw_milliseconds: u32,
    ) -> u32;
    pub(crate) fn GetOverlappedResult(
        h_file: *mut c_void,
        lp_overlapped: *mut Overlapped,
        lp_number_of_bytes_transferred: *mut u32,
        b_wait: i32,
    ) -> i32;
    pub(crate) fn CancelIoEx(h_file: *mut c_void, lp_overlapped: *mut Overlapped) -> i32;
    fn GetFileInformationByHandle(
        h_file: *mut c_void,
        lp_file_information: *mut ByHandleFileInformation,
    ) -> i32;
    pub(crate) fn GetLastError() -> u32;
    fn CloseHandle(h_object: *mut c_void) -> i32;
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct WinDirIdentity {
    volume_serial: u32,
    index_high: u32,
    index_low: u32,
}

fn to_wide_nul(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain(Some(0)).collect()
}

pub(crate) fn open_dir_handle(
    path: &Path,
    desired_access: u32,
    overlapped: bool,
) -> Result<*mut c_void, u32> {
    let wide = to_wide_nul(path);
    let flags = if overlapped {
        FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED
    } else {
        FILE_FLAG_BACKUP_SEMANTICS
    };
    // SAFETY: `wide` is NUL-terminated UTF-16; all optional pointers are null.
    let handle = unsafe {
        CreateFileW(
            wide.as_ptr(),
            desired_access,
            FILE_SHARE_ALL,
            std::ptr::null_mut(),
            OPEN_EXISTING,
            flags,
            std::ptr::null_mut(),
        )
    };
    if handle.is_null() || handle == INVALID_HANDLE_VALUE {
        // SAFETY: GetLastError has no preconditions.
        Err(unsafe { GetLastError() })
    } else {
        Ok(handle)
    }
}

fn query_dir_identity(handle: *mut c_void) -> Option<WinDirIdentity> {
    let mut info = std::mem::MaybeUninit::<ByHandleFileInformation>::zeroed();
    // SAFETY: `handle` is an open file/directory handle and `info` is valid writable memory.
    let ok = unsafe { GetFileInformationByHandle(handle, info.as_mut_ptr()) };
    if ok == 0 {
        return None;
    }
    // SAFETY: GetFileInformationByHandle succeeded and initialized `info`.
    let info = unsafe { info.assume_init() };
    Some(WinDirIdentity {
        volume_serial: info.volume_serial_number,
        index_high: info.file_index_high,
        index_low: info.file_index_low,
    })
}

/// Volume serial and file index: a replacement changes them even when size and times match.
pub(crate) fn file_identity(path: &Path) -> Option<(u64, u64)> {
    // Canonical paths carry the long-path prefix.
    let native = std::fs::canonicalize(path).ok()?;
    let handle = HandleGuard(open_dir_handle(&native, 0, false).ok()?);
    let id = query_dir_identity(handle.0)?;
    let index = (u64::from(id.index_high) << 32) | u64::from(id.index_low);
    Some((id.volume_serial.into(), index))
}

enum RootProbeOutcome {
    Same,
    GoneOrReplaced,
    AccessDenied,
    TransientError,
}

fn probe_root_identity(native_root: &Path, expected: Option<WinDirIdentity>) -> RootProbeOutcome {
    match open_dir_handle(native_root, 0, false) {
        Ok(handle) => {
            let current = query_dir_identity(handle);
            // SAFETY: `handle` was just opened by open_dir_handle.
            unsafe {
                CloseHandle(handle);
            }
            match (expected, current) {
                (Some(exp), Some(cur)) if exp == cur => RootProbeOutcome::Same,
                (Some(_), Some(_)) => RootProbeOutcome::GoneOrReplaced,
                _ => RootProbeOutcome::TransientError,
            }
        }
        Err(code) if code == ERROR_FILE_NOT_FOUND || code == ERROR_PATH_NOT_FOUND => {
            RootProbeOutcome::GoneOrReplaced
        }
        Err(code) if code == ERROR_ACCESS_DENIED => RootProbeOutcome::AccessDenied,
        Err(_) => RootProbeOutcome::TransientError,
    }
}

pub(crate) struct HandleGuard(pub(crate) *mut c_void);
// SAFETY: Win32 kernel HANDLEs are process-global tokens safe to transfer and share across threads.
unsafe impl Send for HandleGuard {}
// SAFETY: as above; callers only pass the HANDLE value to thread-safe Win32 calls.
unsafe impl Sync for HandleGuard {}

impl Drop for HandleGuard {
    fn drop(&mut self) {
        if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
            // SAFETY: HandleGuard uniquely owns this Win32 HANDLE.
            unsafe {
                CloseHandle(self.0);
            }
            self.0 = std::ptr::null_mut();
        }
    }
}

struct WatcherSlot {
    identity: Option<WinDirIdentity>,
    stop: Arc<AtomicBool>,
    stop_event: usize,
    dir_handle: usize,
    done: Arc<(Mutex<bool>, Condvar)>,
    thread: Option<JoinHandle<()>>,
}

impl WatcherSlot {
    fn is_done(&self) -> bool {
        self.done.0.lock().map(|g| *g).unwrap_or(true)
    }

    fn signal_stop(&self) {
        self.stop.store(true, Ordering::Release);
        // Serialize against the reader's handle close so SetEvent/CancelIoEx never touch closed HANDLEs.
        let Ok(finished) = self.done.0.lock() else {
            return;
        };
        if *finished {
            return;
        }
        if self.stop_event != 0 {
            // SAFETY: `done` lock proves the reader thread has not closed `stop_event` yet.
            unsafe {
                SetEvent(self.stop_event as *mut c_void);
            }
        }
        if self.dir_handle != 0 {
            // SAFETY: `done` lock proves the reader thread has not closed `dir_handle` yet.
            unsafe {
                CancelIoEx(self.dir_handle as *mut c_void, std::ptr::null_mut());
            }
        }
    }

    fn wait_closed(&mut self, timeout: Duration) -> bool {
        self.signal_stop();
        let (lock, cv) = &*self.done;
        let finished = if let Ok(mut guard) = lock.lock() {
            let deadline = Instant::now() + timeout;
            while !*guard {
                let rem = deadline.saturating_duration_since(Instant::now());
                if rem.is_zero() {
                    break;
                }
                let (next, _) = cv
                    .wait_timeout(guard, rem)
                    .unwrap_or_else(|e| e.into_inner());
                guard = next;
            }
            *guard
        } else {
            false
        };
        if finished {
            if let Some(handle) = self.thread.take() {
                let _ = handle.join();
            }
        }
        finished
    }
}

struct WindowsSlotsState {
    stopped: bool,
    map: HashMap<String, WatcherSlot>,
}

pub struct WindowsWatcherState {
    filter: Arc<WatchFilter>,
    include_dir_meta: bool,
    tx: mpsc::SyncSender<BatchItem>,
    overflow_pending: Arc<AtomicBool>,
    shallow_dirty: Arc<AtomicBool>,
    fatal_error: Arc<Mutex<Option<String>>>,
    slots: Mutex<WindowsSlotsState>,
    retiring: Mutex<Vec<WatcherSlot>>,
}

fn slot_key(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/").to_lowercase()
}

fn is_win_missing_code(code: Option<u32>) -> bool {
    matches!(code, Some(ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND))
}

pub(crate) fn send_bounded_win(
    tx: &mpsc::SyncSender<BatchItem>,
    overflow_pending: &AtomicBool,
    shallow_dirty: &AtomicBool,
    fatal_error: &Mutex<Option<String>>,
    item: BatchItem,
) {
    if let Err(mpsc::TrySendError::Full(dropped)) = tx.try_send(item) {
        match dropped {
            BatchItem::WatchShallowParent(_) | BatchItem::UnwatchShallowParent(_) => {
                shallow_dirty.store(true, Ordering::Release);
            }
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

impl WindowsWatcherState {
    pub fn start(
        filter: Arc<WatchFilter>,
        include_dir_meta: bool,
        tx: mpsc::SyncSender<BatchItem>,
        overflow_pending: Arc<AtomicBool>,
        shallow_dirty: Arc<AtomicBool>,
        fatal_error: Arc<Mutex<Option<String>>>,
    ) -> Result<Arc<Self>, String> {
        let state = Arc::new(Self {
            filter: filter.clone(),
            include_dir_meta,
            tx,
            overflow_pending,
            shallow_dirty,
            fatal_error,
            slots: Mutex::new(WindowsSlotsState {
                stopped: false,
                map: HashMap::new(),
            }),
            retiring: Mutex::new(Vec::new()),
        });
        if filter.is_shallow() {
            for (idx, dir) in filter.shallow_watch_dirs().into_iter().enumerate() {
                if let Err((code, err)) = state.watch_dir_inner(&dir, false, idx == 0) {
                    if idx == 0 || !is_win_missing_code(code) {
                        state.stop_all(Duration::from_millis(1000));
                        return Err(err);
                    }
                }
            }
        } else {
            state
                .watch_dir_inner(filter.root(), true, true)
                .map_err(|(_, err)| err)?;
        }
        Ok(state)
    }

    pub fn watch_dir(&self, logical_dir: &Path, recursive: bool, is_root: bool) -> Result<(), String> {
        self.watch_dir_inner(logical_dir, recursive, is_root)
            .map_err(|(_, err)| err)
    }

    fn watch_dir_inner(
        &self,
        logical_dir: &Path,
        recursive: bool,
        is_root: bool,
    ) -> Result<(), (Option<u32>, String)> {
        if self.slots.lock().map(|s| s.stopped).unwrap_or(true) {
            return Ok(());
        }
        let native_dir = self.filter.to_native_path(logical_dir);
        let dir_raw = open_dir_handle(&native_dir, FILE_LIST_DIRECTORY, true).map_err(|code| {
            (
                Some(code),
                format!(
                    "CreateFileW failed for {}: {}",
                    logical_dir.display(),
                    io::Error::from_raw_os_error(code as i32)
                ),
            )
        })?;
        let identity = query_dir_identity(dir_raw);

        let key = slot_key(logical_dir);
        let replaced_slot = {
            let mut slots = self
                .slots
                .lock()
                .map_err(|_| (None, "windows watcher slots lock poisoned".to_string()))?;
            if slots.stopped {
                // SAFETY: dir_raw is a freshly opened handle we must release immediately on stop.
                unsafe {
                    CloseHandle(dir_raw);
                }
                return Ok(());
            }
            if let Some(existing) = slots.map.get(&key) {
                if existing.identity.is_some()
                    && existing.identity == identity
                    && !existing.is_done()
                {
                    // SAFETY: dir_raw is a freshly opened duplicate handle we no longer need.
                    unsafe {
                        CloseHandle(dir_raw);
                    }
                    return Ok(());
                }
            }
            slots.map.remove(&key)
        };
        if let Some(mut prev) = replaced_slot {
            if !prev.wait_closed(Duration::from_millis(500)) {
                if let Ok(mut retiring) = self.retiring.lock() {
                    retiring.push(prev);
                }
            }
        }

        // SAFETY: Creates two unnamed manual-reset Win32 events.
        let io_event = unsafe { CreateEventW(std::ptr::null_mut(), 1, 0, std::ptr::null()) };
        // SAFETY: Creates an unnamed manual-reset Win32 stop event.
        let stop_event = unsafe { CreateEventW(std::ptr::null_mut(), 1, 0, std::ptr::null()) };
        if io_event.is_null() || stop_event.is_null() {
            // SAFETY: Close any created handles before returning error.
            unsafe {
                if !io_event.is_null() {
                    CloseHandle(io_event);
                }
                if !stop_event.is_null() {
                    CloseHandle(stop_event);
                }
                CloseHandle(dir_raw);
            }
            return Err((None, "CreateEventW failed".into()));
        }

        let dir_guard = HandleGuard(dir_raw);
        let io_guard = HandleGuard(io_event);
        let stop_guard = HandleGuard(stop_event);
        let stop_flag = Arc::new(AtomicBool::new(false));
        let done = Arc::new((Mutex::new(false), Condvar::new()));

        let t_stop = stop_flag.clone();
        let t_done = done.clone();
        let t_filter = self.filter.clone();
        let t_tx = self.tx.clone();
        let t_ov = self.overflow_pending.clone();
        let t_sd = self.shallow_dirty.clone();
        let t_fatal = self.fatal_error.clone();
        let t_logical = logical_dir.to_path_buf();
        let t_native = native_dir;
        let t_include_dir = self.include_dir_meta;
        let dir_addr = dir_raw as usize;
        let stop_addr = stop_event as usize;

        let handle = thread::Builder::new()
            .name("orca-win-rdcw".into())
            .spawn(move || {
                run_win_dir_reader(
                    &dir_guard,
                    &io_guard,
                    &stop_guard,
                    t_logical,
                    t_native,
                    identity,
                    recursive,
                    is_root,
                    t_filter,
                    t_include_dir,
                    t_stop,
                    t_tx,
                    t_ov,
                    t_sd,
                    t_fatal,
                );
                // Mark done and close owned Win32 HANDLEs under the `done` lock so `signal_stop`
                // can never call SetEvent or CancelIoEx on a closed handle.
                let (lock, cv) = &*t_done;
                if let Ok(mut finished) = lock.lock() {
                    *finished = true;
                    drop(dir_guard);
                    drop(io_guard);
                    drop(stop_guard);
                    cv.notify_all();
                } else {
                    drop(dir_guard);
                    drop(io_guard);
                    drop(stop_guard);
                }
            })
            .map_err(|err| (None, format!("spawn Windows watcher thread failed: {err}")))?;

        let new_slot = WatcherSlot {
            identity,
            stop: stop_flag,
            stop_event: stop_addr,
            dir_handle: dir_addr,
            done,
            thread: Some(handle),
        };
        let aborted_slot = match self.slots.lock() {
            Ok(mut slots) if !slots.stopped => {
                slots.map.insert(key, new_slot);
                None
            }
            _ => Some(new_slot),
        };
        if let Some(mut slot) = aborted_slot {
            // stop_all() raced watch_dir_inner(); close the handle and join the thread immediately.
            if !slot.wait_closed(Duration::from_millis(500)) {
                if let Ok(mut retiring) = self.retiring.lock() {
                    retiring.push(slot);
                }
            }
        }
        Ok(())
    }

    pub fn unwatch_dir(&self, logical_dir: &Path) {
        let key = slot_key(logical_dir);
        let descendant_prefix = format!("{key}/");
        let removed: Vec<WatcherSlot> = self
            .slots
            .lock()
            .map(|mut s| {
                let matching: Vec<String> = s
                    .map
                    .keys()
                    .filter(|k| *k == &key || k.starts_with(&descendant_prefix))
                    .cloned()
                    .collect();
                matching.into_iter().filter_map(|k| s.map.remove(&k)).collect()
            })
            .unwrap_or_default();
        for mut slot in removed {
            if !slot.wait_closed(Duration::from_millis(500)) {
                if let Ok(mut retiring) = self.retiring.lock() {
                    retiring.push(slot);
                }
            }
        }
    }

    pub fn resync_shallow_parents(&self) -> Result<(), String> {
        if !self.filter.is_shallow() {
            return Ok(());
        }
        let mut active_keys: std::collections::HashSet<String> = std::collections::HashSet::new();
        active_keys.insert(slot_key(self.filter.root()));
        for (idx, sub) in self.filter.shallow_watch_dirs().into_iter().enumerate() {
            if idx == 0 {
                continue;
            }
            match self.watch_dir_inner(&sub, false, false) {
                Ok(()) => {
                    active_keys.insert(slot_key(&sub));
                }
                Err((code, err)) => {
                    if !is_win_missing_code(code) {
                        return Err(err);
                    }
                }
            }
        }
        // Prune any stale non-root slots (including descendants of removed parents) that are no longer active.
        let stale: Vec<WatcherSlot> = self
            .slots
            .lock()
            .map(|mut s| {
                let to_remove: Vec<String> = s
                    .map
                    .keys()
                    .filter(|k| !active_keys.contains(*k))
                    .cloned()
                    .collect();
                to_remove.into_iter().filter_map(|k| s.map.remove(&k)).collect()
            })
            .unwrap_or_default();
        for mut slot in stale {
            if !slot.wait_closed(Duration::from_millis(500)) {
                if let Ok(mut retiring) = self.retiring.lock() {
                    retiring.push(slot);
                }
            }
        }
        Ok(())
    }

    /// Signals all directory watchers (including previously replaced/unwatched slots still closing)
    /// to stop, cancels pending I/O, and waits until every directory HANDLE is confirmed closed.
    pub fn stop_all(&self, timeout: Duration) -> bool {
        let mut drained: Vec<WatcherSlot> = self
            .slots
            .lock()
            .map(|mut s| {
                s.stopped = true;
                s.map.drain().map(|(_, v)| v).collect()
            })
            .unwrap_or_default();
        if let Ok(mut retiring) = self.retiring.lock() {
            drained.extend(retiring.drain(..));
        }
        for slot in &drained {
            slot.signal_stop();
        }
        let deadline = Instant::now() + timeout;
        let mut all_closed = true;
        for mut slot in drained {
            let rem = deadline.saturating_duration_since(Instant::now());
            if !slot.wait_closed(rem) {
                all_closed = false;
            }
        }
        all_closed
    }

    pub fn wake(&self) {
        fence(Ordering::SeqCst);
        let _ = self.tx.try_send(BatchItem::Wake);
    }
}

#[allow(clippy::too_many_arguments)]
fn run_win_dir_reader(
    dir_handle: &HandleGuard,
    io_event: &HandleGuard,
    stop_event: &HandleGuard,
    logical_dir: PathBuf,
    native_dir: PathBuf,
    initial_identity: Option<WinDirIdentity>,
    recursive: bool,
    is_root: bool,
    filter: Arc<WatchFilter>,
    include_dir_meta: bool,
    stop: Arc<AtomicBool>,
    tx: mpsc::SyncSender<BatchItem>,
    overflow_pending: Arc<AtomicBool>,
    shallow_dirty: Arc<AtomicBool>,
    fatal_error: Arc<Mutex<Option<String>>>,
) {
    let mut buffer = vec![0u8; DIR_BUFFER_BYTES];
    let wait_handles = [io_event.0, stop_event.0];
    let root_check_interval = std::time::Duration::from_millis(u64::from(ROOT_IDLE_CHECK_MS));
    let mut last_root_check = std::time::Instant::now();

    while !stop.load(Ordering::Acquire) {
        // SAFETY: io_event is a valid manual-reset Win32 event owned by this thread.
        unsafe {
            ResetEvent(io_event.0);
        }
        let mut overlapped = Overlapped {
            internal: 0,
            internal_high: 0,
            offset: 0,
            offset_high: 0,
            h_event: io_event.0,
        };
        let mut bytes_returned: u32 = 0;
        // SAFETY: buffer and overlapped stay pinned on this stack frame until WaitForMultipleObjects
        // completes or CancelIoEx + GetOverlappedResult(wait=1) returns.
        let ok = unsafe {
            ReadDirectoryChangesW(
                dir_handle.0,
                buffer.as_mut_ptr().cast::<c_void>(),
                buffer.len() as u32,
                i32::from(recursive),
                FILE_NOTIFY_FILTER,
                &mut bytes_returned,
                &mut overlapped,
                std::ptr::null_mut(),
            )
        };
        if ok == 0 {
            // SAFETY: GetLastError has no preconditions.
            let err = unsafe { GetLastError() };
            if err != ERROR_IO_PENDING {
                if handle_win_read_error(
                    err,
                    is_root,
                    &native_dir,
                    initial_identity,
                    &tx,
                    &overflow_pending,
                    &shallow_dirty,
                    &fatal_error,
                ) {
                    return;
                }
                continue;
            }
        }

        loop {
            let wait_ms = if is_root { ROOT_IDLE_CHECK_MS } else { 5_000 };
            // SAFETY: wait_handles contains two live Win32 event HANDLEs.
            let wait_rc = unsafe { WaitForMultipleObjects(2, wait_handles.as_ptr(), 0, wait_ms) };
            if wait_rc == WAIT_OBJECT_0 {
                break;
            }
            if wait_rc == WAIT_OBJECT_0 + 1 || stop.load(Ordering::Acquire) {
                // SAFETY: Cancel pending overlapped read and wait for completion before dropping buffer.
                unsafe {
                    CancelIoEx(dir_handle.0, &mut overlapped);
                    let mut ignored = 0u32;
                    GetOverlappedResult(dir_handle.0, &mut overlapped, &mut ignored, 1);
                }
                return;
            }
            if wait_rc == WAIT_TIMEOUT && is_root {
                last_root_check = std::time::Instant::now();
                match probe_root_identity(&native_dir, initial_identity) {
                    RootProbeOutcome::Same
                    | RootProbeOutcome::AccessDenied
                    | RootProbeOutcome::TransientError => {}
                    RootProbeOutcome::GoneOrReplaced => {
                        // SAFETY: Cancel pending overlapped read before returning so buffer isn't freed mid-I/O.
                        unsafe {
                            CancelIoEx(dir_handle.0, &mut overlapped);
                            let mut ignored = 0u32;
                            GetOverlappedResult(dir_handle.0, &mut overlapped, &mut ignored, 1);
                        }
                        send_bounded_win(
                            &tx,
                            &overflow_pending,
                            &shallow_dirty,
                            &fatal_error,
                            BatchItem::RootDeleted,
                        );
                        return;
                    }
                }
            }
        }

        if is_root && last_root_check.elapsed() >= root_check_interval {
            last_root_check = std::time::Instant::now();
            if matches!(
                probe_root_identity(&native_dir, initial_identity),
                RootProbeOutcome::GoneOrReplaced
            ) {
                send_bounded_win(
                    &tx,
                    &overflow_pending,
                    &shallow_dirty,
                    &fatal_error,
                    BatchItem::RootDeleted,
                );
                return;
            }
        }

        let mut transferred: u32 = 0;
        // SAFETY: io_event is signaled so GetOverlappedResult completes immediately.
        let res = unsafe { GetOverlappedResult(dir_handle.0, &mut overlapped, &mut transferred, 0) };
        if res == 0 {
            // SAFETY: GetLastError has no preconditions.
            let err = unsafe { GetLastError() };
            if err == ERROR_OPERATION_ABORTED || stop.load(Ordering::Acquire) {
                return;
            }
            if handle_win_read_error(
                err,
                is_root,
                &native_dir,
                initial_identity,
                &tx,
                &overflow_pending,
                &shallow_dirty,
                &fatal_error,
            ) {
                return;
            }
            continue;
        }
        if transferred == 0 {
            // Win32 ReadDirectoryChangesW signals kernel notify buffer overflow with 0 bytes transferred.
            shallow_dirty.store(true, Ordering::Release);
            send_bounded_win(
                &tx,
                &overflow_pending,
                &shallow_dirty,
                &fatal_error,
                BatchItem::Overflow,
            );
            continue;
        }

        let mut offset: usize = 0;
        let limit = (transferred as usize).min(buffer.len());
        while offset + 12 <= limit {
            let next_entry_offset = u32::from_le_bytes([
                buffer[offset],
                buffer[offset + 1],
                buffer[offset + 2],
                buffer[offset + 3],
            ]) as usize;
            let action = u32::from_le_bytes([
                buffer[offset + 4],
                buffer[offset + 5],
                buffer[offset + 6],
                buffer[offset + 7],
            ]);
            let name_byte_len = u32::from_le_bytes([
                buffer[offset + 8],
                buffer[offset + 9],
                buffer[offset + 10],
                buffer[offset + 11],
            ]) as usize;
            let name_start = offset + 12;
            let name_end = name_start.saturating_add(name_byte_len).min(limit);
            let mut wide = Vec::with_capacity((name_end - name_start) / 2);
            let mut pos = name_start;
            while pos + 1 < name_end {
                wide.push(u16::from_le_bytes([buffer[pos], buffer[pos + 1]]));
                pos += 2;
            }
            let rel_name = String::from_utf16_lossy(&wide);
            if !rel_name.is_empty() {
                let full_path = logical_dir.join(&rel_name);
                dispatch_win_event(
                    action,
                    &full_path,
                    &filter,
                    include_dir_meta,
                    &tx,
                    &overflow_pending,
                    &shallow_dirty,
                    &fatal_error,
                );
            }
            if next_entry_offset == 0 {
                break;
            }
            offset = offset.saturating_add(next_entry_offset);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn handle_win_read_error(
    err: u32,
    is_root: bool,
    native_dir: &Path,
    initial_identity: Option<WinDirIdentity>,
    tx: &mpsc::SyncSender<BatchItem>,
    overflow_pending: &AtomicBool,
    shallow_dirty: &AtomicBool,
    fatal_error: &Mutex<Option<String>>,
) -> bool {
    if err == ERROR_NOTIFY_ENUM_DIR {
        shallow_dirty.store(true, Ordering::Release);
        send_bounded_win(
            tx,
            overflow_pending,
            shallow_dirty,
            fatal_error,
            BatchItem::Overflow,
        );
        return false;
    }
    if is_root {
        match probe_root_identity(native_dir, initial_identity) {
            RootProbeOutcome::GoneOrReplaced => {
                send_bounded_win(
                    tx,
                    overflow_pending,
                    shallow_dirty,
                    fatal_error,
                    BatchItem::RootDeleted,
                );
                return true;
            }
            RootProbeOutcome::AccessDenied if err == ERROR_ACCESS_DENIED => {
                // On NTFS, deleting an open directory puts it in STATUS_DELETE_PENDING (mapped to
                // ERROR_ACCESS_DENIED on both ReadDirectoryChangesW and CreateFileW). Exit so our
                // HANDLE closes immediately and the directory can be reclaimed.
                send_bounded_win(
                    tx,
                    overflow_pending,
                    shallow_dirty,
                    fatal_error,
                    BatchItem::RootDeleted,
                );
                return true;
            }
            _ => {
                send_bounded_win(
                    tx,
                    overflow_pending,
                    shallow_dirty,
                    fatal_error,
                    BatchItem::WatchError(format!(
                        "ReadDirectoryChangesW failed: {}",
                        io::Error::from_raw_os_error(err as i32)
                    )),
                );
                return true;
            }
        }
    }
    // Non-root shallow parent disappeared or became unwatched: mark dirty and let this slot exit.
    shallow_dirty.store(true, Ordering::Release);
    true
}

// Classifying a save's temporary file should not open a handle on it. Reparse points
// still need the distinction between the link itself and its target for directory crawls.
fn plain_directory_flag(path: &Path) -> Option<bool> {
    let wide = to_wide_nul(path);
    // SAFETY: wide is NUL-terminated UTF-16 and lives through the call.
    let attrs = unsafe { GetFileAttributesW(wide.as_ptr()) };
    if attrs == INVALID_FILE_ATTRIBUTES || attrs & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return None;
    }
    Some(attrs & FILE_ATTRIBUTE_DIRECTORY != 0)
}

#[allow(clippy::too_many_arguments)]
fn dispatch_win_event(
    action: u32,
    path: &Path,
    filter: &WatchFilter,
    include_dir_meta: bool,
    tx: &mpsc::SyncSender<BatchItem>,
    overflow_pending: &AtomicBool,
    shallow_dirty: &AtomicBool,
    fatal_error: &Mutex<Option<String>>,
) {
    if paths_equal_clean(path, filter.root()) {
        return;
    }
    let kind = match action {
        FILE_ACTION_ADDED | FILE_ACTION_RENAMED_NEW_NAME => "create",
        FILE_ACTION_REMOVED | FILE_ACTION_RENAMED_OLD_NAME => "delete",
        FILE_ACTION_MODIFIED => "update",
        _ => return,
    };
    let should_emit = filter.should_emit(path);
    let is_configured_shallow_parent = filter.is_configured_shallow_include_parent(path);
    if !should_emit && !is_configured_shallow_parent {
        return;
    }
    if is_configured_shallow_parent {
        if kind == "delete" {
            send_bounded_win(
                tx,
                overflow_pending,
                shallow_dirty,
                fatal_error,
                BatchItem::UnwatchShallowParent(path.to_path_buf()),
            );
            for inc in filter.configured_included_files_under(path) {
                send_bounded_win(
                    tx,
                    overflow_pending,
                    shallow_dirty,
                    fatal_error,
                    BatchItem::Event(WatcherEvent {
                        kind: "delete",
                        path: inc.to_string_lossy().into_owned(),
                        is_directory: None,
                    }),
                );
            }
        } else if kind == "create" && filter.is_shallow_include_parent(path) {
            let native_p = filter.to_native_path(path);
            if std::fs::symlink_metadata(&native_p).is_ok_and(|m| m.is_dir()) {
                send_bounded_win(
                    tx,
                    overflow_pending,
                    shallow_dirty,
                    fatal_error,
                    BatchItem::WatchShallowParent(path.to_path_buf()),
                );
            }
        }
    }
    if !should_emit {
        return;
    }
    let mut is_real_dir = false;
    let mut pub_is_dir = false;
    if kind != "delete" && (include_dir_meta || kind == "update" || (kind == "create" && !filter.is_shallow())) {
        let native_p = filter.to_native_path(path);
        if let Some(directory) = plain_directory_flag(&native_p) {
            is_real_dir = directory;
            pub_is_dir = directory;
        } else if let Ok(lmeta) = std::fs::symlink_metadata(&native_p) {
            is_real_dir = lmeta.is_dir();
            pub_is_dir = if include_dir_meta && lmeta.file_type().is_symlink() {
                std::fs::metadata(&native_p).is_ok_and(|m| m.is_dir())
            } else {
                is_real_dir
            };
        }
    }
    if kind == "update" && is_real_dir {
        return;
    }
    if kind == "create" && !filter.is_shallow() && is_real_dir {
        send_bounded_win(
            tx,
            overflow_pending,
            shallow_dirty,
            fatal_error,
            BatchItem::CrawlNewDir(path.to_path_buf()),
        );
    }
    send_bounded_win(
        tx,
        overflow_pending,
        shallow_dirty,
        fatal_error,
        BatchItem::Event(WatcherEvent {
            kind,
            path: path.to_string_lossy().into_owned(),
            is_directory: if include_dir_meta && kind != "delete" {
                Some(pub_is_dir)
            } else {
                None
            },
        }),
    );
}
