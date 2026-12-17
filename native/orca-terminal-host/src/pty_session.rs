use crate::process_inspect;
#[cfg(unix)]
use crate::unix_pty::{
    dup_nonblocking_cloexec, spawn_unix_pty, UnixPtyChild, UnixPtyMaster, UnixPtySpawnConfig,
};
#[cfg(windows)]
use crate::startup_vt_filter::{is_terminal_query_reply, StartupVisibleOutputScanner};
#[cfg(windows)]
use crate::windows_conpty::{
    spawn_windows_conpty, WinConPtyChild, WinConPtyKiller, WinConPtyMaster,
    WindowsConPtySpawnConfig,
};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::io::{self, Read, Write};
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::unix::io::{AsRawFd, RawFd};

const READ_BUF_SIZE: usize = 64 * 1024;
pub const MAX_SESSION_META_BYTES: usize = 16 * 1024;
const MAX_PENDING_WRITE_BYTES: usize = 16 * 1024 * 1024;
const CONTROL_WRITE_HEADROOM_BYTES: usize = 4 * 1024;
#[cfg(unix)]
const WRITE_DRAIN_POLL_TIMEOUT_MS: i32 = 100;
#[cfg(unix)]
const DISPOSE_HANGUP_GRACE: Duration = Duration::from_millis(300);
#[cfg(unix)]
const POST_EXIT_DRAIN_GRACE: Duration = Duration::from_millis(50);
#[cfg(unix)]
const POST_EXIT_DRAIN_MAX: Duration = Duration::from_millis(500);
// Hold early Ctrl+C writes on Windows ConPTY until the shell emits its first visible byte
// (after installing its Ctrl+C handler), bounded so silent commands still interrupt promptly.
#[cfg(windows)]
const WINDOWS_STARTUP_CTRL_C_GRACE: Duration = Duration::from_secs(3);

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnRequest {
    pub pty_id: u32,
    pub file: String,
    #[serde(default)]
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub env: Option<Vec<(String, String)>>,
    #[serde(default)]
    pub name: Option<String>,
    pub cols: u16,
    pub rows: u16,
    #[cfg(unix)]
    pub pixels: Option<[u16; 2]>,
    #[serde(default)]
    pub active_process_limit: Option<u32>,
    #[serde(default)]
    pub conpty_dll_path: Option<String>,
    #[serde(default)]
    pub prefer_system_conpty: bool,
    #[serde(default)]
    pub meta: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnResponse {
    #[cfg(unix)]
    pub applied_pixels: bool,
    pub pty_id: u32,
    pub pid: u32,
    pub pts_name: Option<String>,
    pub pid_start_identity: Option<u64>,
    pub has_job: bool,
    pub uses_system_conpty: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectResponse {
    pub pty_id: u32,
    pub pid: Option<u32>,
    pub alive: bool,
    pub fg_pgid: Option<i32>,
    pub foreground_process: Option<String>,
    pub has_children: Option<bool>,
    pub tty: Option<String>,
    pub job_pids: Option<Vec<u32>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub pty_id: u32,
    pub pid: u32,
    pub pts_name: Option<String>,
    pub cols: u16,
    pub rows: u16,
    pub is_alive: bool,
    pub fg_pgid: i32,
    pub has_job: bool,
    pub uses_system_conpty: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub meta: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum HostEvent {
    #[serde(rename_all = "camelCase")]
    Exit {
        pty_id: u32,
        exit_code: u32,
        signal: Option<u32>,
    },
    #[serde(rename_all = "camelCase")]
    InputClosed { pty_id: u32, reason: String },
}

pub type DataCallback = Arc<dyn Fn(u32, i32, &[u8]) + Send + Sync>;
pub type EventCallback = Arc<dyn Fn(HostEvent) + Send + Sync>;

#[cfg(unix)]
struct WakeupPipe {
    read_fd: RawFd,
    write_fd: RawFd,
}

#[cfg(unix)]
impl WakeupPipe {
    fn new() -> io::Result<Self> {
        use std::os::fd::IntoRawFd;
        let (read_fd, write_fd) = crate::unix_pty::create_nonblocking_cloexec_pipe()?;
        Ok(Self {
            read_fd: read_fd.into_raw_fd(),
            write_fd: write_fd.into_raw_fd(),
        })
    }

    fn wake(&self) {
        let byte = [1u8; 1];
        // SAFETY: write_fd is a valid non-blocking pipe FD owned by self.
        unsafe {
            let _ = libc::write(self.write_fd, byte.as_ptr().cast::<libc::c_void>(), 1);
        }
    }

    fn drain(&self) {
        let mut buf = [0u8; 64];
        loop {
            // SAFETY: read_fd is a valid non-blocking pipe FD owned by self.
            let n = unsafe {
                libc::read(
                    self.read_fd,
                    buf.as_mut_ptr().cast::<libc::c_void>(),
                    buf.len(),
                )
            };
            if n <= 0 {
                break;
            }
        }
    }
}

#[cfg(unix)]
impl Drop for WakeupPipe {
    fn drop(&mut self) {
        // SAFETY: both FDs are exclusively owned by this WakeupPipe.
        unsafe {
            let _ = libc::close(self.read_fd);
            let _ = libc::close(self.write_fd);
        }
    }
}

#[derive(Default)]
struct PauseState {
    paused: bool,
    closed: bool,
}

#[derive(Default)]
struct ExitCoordination {
    reader_done: bool,
    child_exit: Option<(u32, Option<u32>)>,
    exit_emitted: bool,
}

struct QueuedWrite {
    bytes: Vec<u8>,
    #[cfg(unix)]
    expected_fg_pgid: Option<i32>,
    #[cfg(windows)]
    deferred_ctrl_c: bool,
}

struct WriteQueue {
    chunks: VecDeque<QueuedWrite>,
    queued_bytes: usize,
    draining: bool,
    overflow_warned: bool,
    #[cfg(windows)]
    startup_output_ready: bool,
    #[cfg(windows)]
    startup_deadline: Instant,
}

impl WriteQueue {
    fn new() -> Self {
        Self {
            chunks: VecDeque::new(),
            queued_bytes: 0,
            draining: false,
            overflow_warned: false,
            #[cfg(windows)]
            startup_output_ready: false,
            #[cfg(windows)]
            startup_deadline: Instant::now() + WINDOWS_STARTUP_CTRL_C_GRACE,
        }
    }
}

type PtyWriter = std::fs::File;

#[derive(Clone, Copy, PartialEq, Eq)]
enum IoStartState {
    NotStarted,
    Starting,
    DisposedBeforeStart,
    DisposedWhileStarting,
    Started,
}

pub struct PendingSessionIo {
    #[cfg(unix)]
    child: UnixPtyChild,
    #[cfg(windows)]
    child: WinConPtyChild,
    reader_file: std::fs::File,
    emit_data: DataCallback,
}

pub struct PtySession {
    pub pty_id: u32,
    pub pid: Option<u32>,
    #[cfg(unix)]
    pub pid_start_identity: Option<u64>,
    pub pts_name: Option<String>,
    meta: Option<String>,
    has_job: bool,
    uses_system_conpty: bool,
    last_fg_pgid: AtomicI32,
    // Strict lock order: writer -> write_queue -> master -> size -> killer -> job
    writer: Mutex<Option<PtyWriter>>,
    write_queue: Mutex<WriteQueue>,
    #[cfg(windows)]
    write_queue_condvar: Condvar,
    #[cfg(unix)]
    master: Mutex<Option<UnixPtyMaster>>,
    #[cfg(windows)]
    master: Mutex<Option<WinConPtyMaster>>,
    size: Mutex<(u16, u16)>,
    #[cfg(windows)]
    killer: Mutex<WinConPtyKiller>,
    #[cfg(windows)]
    job: Mutex<Option<process_inspect::OwnedWinJobHandle>>,
    #[cfg(unix)]
    wakeup: WakeupPipe,
    #[cfg(unix)]
    dispose_fg_snapshot: Mutex<Option<(i32, Option<u64>)>>,
    pause_gate: (Mutex<PauseState>, Condvar),
    exit_coord: Mutex<ExitCoordination>,
    io_start_state: Mutex<IoStartState>,
    is_alive: AtomicBool,
    input_closed: AtomicBool,
    disposed: AtomicBool,
    handles_disposed: AtomicBool,
    emit_event: EventCallback,
    on_exit_cleanup: Arc<dyn Fn(u32, usize) + Send + Sync>,
}

impl PtySession {
    pub fn spawn(
        req: SpawnRequest,
        emit_data: DataCallback,
        emit_event: EventCallback,
        on_exit_cleanup: Arc<dyn Fn(u32, usize) + Send + Sync>,
    ) -> Result<(Arc<Self>, SpawnResponse, PendingSessionIo), String> {
        if let Some(meta) = &req.meta {
            if meta.len() > MAX_SESSION_META_BYTES {
                return Err(format!(
                    "session meta exceeds maximum {MAX_SESSION_META_BYTES} bytes"
                ));
            }
        }
        let cols = req.cols.max(1);
        let rows = req.rows.max(1);

        #[cfg(unix)]
        let (master, pts_name, writer_file, reader_file, wakeup, child, uses_system_conpty) = {
            let _ = (
                req.active_process_limit,
                &req.conpty_dll_path,
                req.prefer_system_conpty,
            );
            let wakeup =
                WakeupPipe::new().map_err(|err| format!("create PTY wakeup pipe failed: {err}"))?;
            let spawned = spawn_unix_pty(UnixPtySpawnConfig {
                file: &req.file,
                args: &req.args,
                cwd: req.cwd.as_deref(),
                env: req.env.as_deref(),
                name: req.name.as_deref(),
                cols,
                rows,
                pixels: req.pixels.unwrap_or_default(),
            })?;
            (
                spawned.master,
                spawned.pts_name,
                spawned.writer_file,
                spawned.reader_file,
                wakeup,
                spawned.child,
                false,
            )
        };

        #[cfg(windows)]
        let (master, pts_name, writer_file, reader_file, child, job, uses_system_conpty) = {
            let spawned = spawn_windows_conpty(WindowsConPtySpawnConfig {
                file: &req.file,
                args: &req.args,
                cwd: req.cwd.as_deref(),
                env_pairs: req.env.as_deref(),
                name: req.name.as_deref(),
                cols,
                rows,
                active_process_limit: req.active_process_limit,
                conpty_dll_path: req.conpty_dll_path.as_deref(),
                prefer_system_conpty: req.prefer_system_conpty,
            })?;
            (
                spawned.master,
                None::<String>,
                spawned.writer_file,
                spawned.reader_file,
                spawned.child,
                spawned.job,
                spawned.uses_system_conpty,
            )
        };

        let pid = child.process_id();
        #[cfg(windows)]
        let killer = child.clone_killer();

        #[cfg(unix)]
        let pid_start_identity = pid.and_then(process_inspect::process_start_identity);
        #[cfg(not(unix))]
        let pid_start_identity: Option<u64> = None;

        #[cfg(windows)]
        let has_job = job.is_some();
        #[cfg(not(windows))]
        let has_job = false;

        let session = Arc::new(Self {
            pty_id: req.pty_id,
            pid,
            #[cfg(unix)]
            pid_start_identity,
            pts_name: pts_name.clone(),
            meta: req.meta,
            has_job,
            uses_system_conpty,
            last_fg_pgid: AtomicI32::new(pid.and_then(|p| i32::try_from(p).ok()).unwrap_or(0)),
            writer: Mutex::new(Some(writer_file)),
            write_queue: Mutex::new(WriteQueue::new()),
            #[cfg(windows)]
            write_queue_condvar: Condvar::new(),
            master: Mutex::new(Some(master)),
            size: Mutex::new((cols, rows)),
            #[cfg(windows)]
            killer: Mutex::new(killer),
            #[cfg(windows)]
            job: Mutex::new(job),
            #[cfg(unix)]
            wakeup,
            #[cfg(unix)]
            dispose_fg_snapshot: Mutex::new(None),
            pause_gate: (Mutex::new(PauseState::default()), Condvar::new()),
            exit_coord: Mutex::new(ExitCoordination::default()),
            io_start_state: Mutex::new(IoStartState::NotStarted),
            is_alive: AtomicBool::new(true),
            input_closed: AtomicBool::new(false),
            disposed: AtomicBool::new(false),
            handles_disposed: AtomicBool::new(false),
            emit_event,
            on_exit_cleanup,
        });

        let pending_io = PendingSessionIo {
            child,
            reader_file,
            emit_data,
        };

        let response = SpawnResponse {
            #[cfg(unix)]
            applied_pixels: req.pixels.is_some(),
            pty_id: req.pty_id,
            pid: pid.unwrap_or(0),
            pts_name,
            pid_start_identity,
            has_job,
            uses_system_conpty,
        };
        Ok((session, response, pending_io))
    }

    #[cfg(unix)]
    pub fn is_alive(&self) -> bool {
        self.is_alive.load(Ordering::Acquire)
    }

    pub fn summary(&self) -> SessionSummary {
        let (cols, rows) = *self.size.lock().unwrap_or_else(|e| e.into_inner());
        SessionSummary {
            pty_id: self.pty_id,
            pid: self.pid.unwrap_or(0),
            pts_name: self.pts_name.clone(),
            cols,
            rows,
            is_alive: self.is_alive.load(Ordering::Acquire),
            fg_pgid: self.last_fg_pgid.load(Ordering::Acquire),
            has_job: self.has_job,
            uses_system_conpty: self.uses_system_conpty,
            meta: self.meta.clone(),
        }
    }

    /// Starts the waiter and reader threads after session registration and SpawnResponse delivery.
    pub fn start_io(self: &Arc<Self>, pending: PendingSessionIo) {
        let disposed_before_start = {
            let mut state = self
                .io_start_state
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            match *state {
                IoStartState::DisposedBeforeStart => true,
                IoStartState::NotStarted => {
                    *state = IoStartState::Starting;
                    false
                }
                IoStartState::Starting
                | IoStartState::DisposedWhileStarting
                | IoStartState::Started => return,
            }
        };
        if disposed_before_start {
            self.dispose_cancelled_spawn(pending);
            return;
        }
        let pty_id = self.pty_id;
        let emit_data = pending.emit_data;
        let reader_file = pending.reader_file;
        // Start pty-read BEFORE publishing `Started` and BEFORE spawning pty-wait so Windows
        // ConPTY always has a draining reader (or closed reader_file on spawn failure) before
        // handle_child_exited or Shutdown/Dispose can call ClosePseudoConsole.
        let read_failed = {
            let session_ref = Arc::clone(self);
            let read_res = std::thread::Builder::new()
                .name(format!("pty-read-{pty_id}"))
                .spawn(move || {
                    #[cfg(unix)]
                    session_ref.run_unix_reader(reader_file, emit_data);
                    #[cfg(windows)]
                    session_ref.run_windows_reader(reader_file, emit_data);
                });
            read_res.is_err()
        };
        let disposed_while_starting = {
            let mut state = self
                .io_start_state
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let was_disposed = *state == IoStartState::DisposedWhileStarting;
            *state = IoStartState::Started;
            was_disposed
        };
        if disposed_while_starting {
            // Complete deferred ClosePseudoConsole/master drop now that reader_file is handed off.
            self.dispose();
        }
        if read_failed {
            // Close the PTY and terminate the child so an interactive child cannot block forever.
            self.dispose();
            self.handle_reader_done();
        }
        let child = pending.child;
        {
            let session_ref = Arc::clone(self);
            let wait_res = std::thread::Builder::new()
                .name(format!("pty-wait-{pty_id}"))
                .spawn(move || {
                    #[cfg(unix)]
                    let (exit_code, signal) = child.wait();
                    #[cfg(windows)]
                    let (exit_code, signal) = (child.wait(), None);
                    session_ref.handle_child_exited(exit_code, signal);
                });
            if wait_res.is_err() {
                #[cfg(unix)]
                self.kill_tree_for_dispose(Some("SIGKILL"));
                #[cfg(windows)]
                self.kill(Some("SIGKILL"));
                #[cfg(unix)]
                self.reap_verified_unix_child_inline();
                self.handle_child_exited(1, None);
            }
        }
    }

    pub fn write_raw(self: &Arc<Self>, data: &[u8]) -> Result<(), String> {
        if data.is_empty() {
            return Ok(());
        }
        if self.disposed.load(Ordering::Acquire) || self.input_closed.load(Ordering::Acquire) {
            return Err("PTY input is closed".to_string());
        }
        #[cfg(unix)]
        {
            self.write_unix_arc(data)
        }
        #[cfg(windows)]
        {
            self.enqueue_windows_write(data)
        }
    }

    pub fn fenced_write(
        self: &Arc<Self>,
        expected_fg_pgid: i32,
        data: &[u8],
    ) -> Result<bool, String> {
        if data.is_empty() {
            return Ok(true);
        }
        if self.disposed.load(Ordering::Acquire) || self.input_closed.load(Ordering::Acquire) {
            return Err("PTY input is closed".to_string());
        }
        #[cfg(unix)]
        {
            let mut writer_guard = self.writer.lock().unwrap_or_else(|e| e.into_inner());
            let fence = (expected_fg_pgid > 0).then_some(expected_fg_pgid);
            if let Some(expected) = fence {
                let current_fg = {
                    let master_guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
                    let master_fd = master_guard.as_ref().map(|m| m.as_raw_fd());
                    process_inspect::foreground_pgrp(master_fd)
                };
                if current_fg != Some(expected) {
                    return Ok(false);
                }
            }
            let Some(file) = writer_guard.as_mut() else {
                drop(writer_guard);
                self.notify_input_closed("writer_closed");
                return Err("PTY writer closed".to_string());
            };
            let drain_file = self.try_write_or_prepare_drain_unix(file, data, fence)?;
            drop(writer_guard);
            if let Some(drain_file) = drain_file {
                self.spawn_unix_write_drainer(drain_file);
            }
            Ok(true)
        }
        #[cfg(windows)]
        {
            let _ = expected_fg_pgid;
            self.enqueue_windows_write(data).map(|()| true)
        }
    }

    #[cfg(unix)]
    fn write_unix_arc(self: &Arc<Self>, data: &[u8]) -> Result<(), String> {
        let mut writer_guard = self.writer.lock().unwrap_or_else(|e| e.into_inner());
        let Some(file) = writer_guard.as_mut() else {
            drop(writer_guard);
            self.notify_input_closed("writer_closed");
            return Err("PTY writer closed".to_string());
        };
        let drain_file = self.try_write_or_prepare_drain_unix(file, data, None)?;
        drop(writer_guard);
        if let Some(drain_file) = drain_file {
            self.spawn_unix_write_drainer(drain_file);
        }
        Ok(())
    }

    #[cfg(unix)]
    fn try_write_or_prepare_drain_unix(
        &self,
        file: &mut std::fs::File,
        data: &[u8],
        expected_fg_pgid: Option<i32>,
    ) -> Result<Option<std::fs::File>, String> {
        {
            let mut queue = self.write_queue.lock().unwrap_or_else(|e| e.into_inner());
            if !queue.chunks.is_empty() || queue.draining {
                let limit = if data.len() <= 4 {
                    MAX_PENDING_WRITE_BYTES + CONTROL_WRITE_HEADROOM_BYTES
                } else {
                    MAX_PENDING_WRITE_BYTES
                };
                if queue.queued_bytes.saturating_add(data.len()) > limit {
                    if !queue.overflow_warned {
                        queue.overflow_warned = true;
                        eprintln!(
                            "orca-terminal-host: PTY {} write queue saturated ({} bytes pending); dropping overflow write without closing input",
                            self.pty_id, queue.queued_bytes
                        );
                    }
                    return Err("PTY write buffer full".to_string());
                }
                let drain_file = if queue.draining {
                    None
                } else {
                    Some(
                        dup_nonblocking_cloexec(file.as_raw_fd())
                            .map_err(|err| format!("dup PTY drain FD failed: {err}"))?,
                    )
                };
                queue.queued_bytes += data.len();
                queue.chunks.push_back(QueuedWrite {
                    bytes: data.to_vec(),
                    expected_fg_pgid,
                });
                if drain_file.is_some() {
                    queue.draining = true;
                }
                return Ok(drain_file);
            }
        }

        let mut offset = 0usize;
        while offset < data.len() {
            if let Some(expected) = expected_fg_pgid {
                let current_fg = {
                    let master_guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
                    let master_fd = master_guard.as_ref().map(|m| m.as_raw_fd());
                    process_inspect::foreground_pgrp(master_fd)
                };
                if current_fg != Some(expected) {
                    return Ok(None);
                }
            }
            match file.write(&data[offset..]) {
                Ok(0) => {
                    self.notify_input_closed("write_zero");
                    return Err("PTY writer returned 0 bytes".to_string());
                }
                Ok(n) => offset += n,
                Err(ref err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(ref err) if err.kind() == io::ErrorKind::WouldBlock => {
                    let remaining = data[offset..].to_vec();
                    let mut queue = self.write_queue.lock().unwrap_or_else(|e| e.into_inner());
                    if queue.queued_bytes.saturating_add(remaining.len()) > MAX_PENDING_WRITE_BYTES
                    {
                        if !queue.overflow_warned {
                            queue.overflow_warned = true;
                            eprintln!(
                                "orca-terminal-host: PTY {} write queue saturated ({} bytes pending); dropping overflow write without closing input",
                                self.pty_id, queue.queued_bytes
                            );
                        }
                        return Err("PTY write buffer full".to_string());
                    }
                    let drain_file = if queue.draining {
                        None
                    } else {
                        Some(
                            dup_nonblocking_cloexec(file.as_raw_fd())
                                .map_err(|err| format!("dup PTY drain FD failed: {err}"))?,
                        )
                    };
                    queue.queued_bytes += remaining.len();
                    queue.chunks.push_back(QueuedWrite {
                        bytes: remaining,
                        expected_fg_pgid,
                    });
                    if drain_file.is_some() {
                        queue.draining = true;
                    }
                    return Ok(drain_file);
                }
                Err(err) => {
                    self.notify_input_closed(&format!("write_failed: {err}"));
                    return Err(format!("write failed: {err}"));
                }
            }
        }
        Ok(None)
    }

    #[cfg(unix)]
    fn spawn_unix_write_drainer(self: &Arc<Self>, mut drain_file: std::fs::File) {
        let session = Arc::clone(self);
        let spawned = std::thread::Builder::new()
            .name(format!("pty-wdrain-{}", self.pty_id))
            .spawn(move || {
                let raw_fd = drain_file.as_raw_fd();
                loop {
                    if session.disposed.load(Ordering::Acquire)
                        || session.input_closed.load(Ordering::Acquire)
                    {
                        session.reset_write_queue();
                        return;
                    }
                    let maybe_chunk = {
                        let mut queue = session
                            .write_queue
                            .lock()
                            .unwrap_or_else(|e| e.into_inner());
                        match queue.chunks.pop_front() {
                            Some(chunk) => {
                                queue.queued_bytes =
                                    queue.queued_bytes.saturating_sub(chunk.bytes.len());
                                if queue.queued_bytes <= MAX_PENDING_WRITE_BYTES / 2 {
                                    queue.overflow_warned = false;
                                }
                                Some(chunk)
                            }
                            None => {
                                queue.draining = false;
                                queue.overflow_warned = false;
                                None
                            }
                        }
                    };
                    let Some(chunk) = maybe_chunk else {
                        return;
                    };

                    let mut offset = 0usize;
                    while offset < chunk.bytes.len() {
                        if session.disposed.load(Ordering::Acquire)
                            || session.input_closed.load(Ordering::Acquire)
                        {
                            session.reset_write_queue();
                            return;
                        }
                        if let Some(expected) = chunk.expected_fg_pgid {
                            let current_fg = {
                                let master_guard =
                                    session.master.lock().unwrap_or_else(|e| e.into_inner());
                                let master_fd = master_guard.as_ref().map(|m| m.as_raw_fd());
                                process_inspect::foreground_pgrp(master_fd)
                            };
                            if current_fg != Some(expected) {
                                // Foreground group changed before this deferred fenced write completed; drop remaining bytes.
                                break;
                            }
                        }
                        match drain_file.write(&chunk.bytes[offset..]) {
                            Ok(0) => {
                                session.notify_input_closed("write_zero");
                                session.reset_write_queue();
                                return;
                            }
                            Ok(n) => {
                                offset += n;
                            }
                            Err(ref err) if err.kind() == io::ErrorKind::Interrupted => continue,
                            Err(ref err) if err.kind() == io::ErrorKind::WouldBlock => {
                                if !session.is_alive.load(Ordering::Acquire) {
                                    session.reset_write_queue();
                                    return;
                                }
                                // Keep polling indefinitely while alive (matching node-pty EAGAIN retries).
                                let mut pfd = libc::pollfd {
                                    fd: raw_fd,
                                    events: libc::POLLOUT,
                                    revents: 0,
                                };
                                // SAFETY: raw_fd is owned by `drain_file` for this entire thread's lifetime.
                                let rc =
                                    unsafe { libc::poll(&mut pfd, 1, WRITE_DRAIN_POLL_TIMEOUT_MS) };
                                if rc < 0 {
                                    if io::Error::last_os_error().kind()
                                        == io::ErrorKind::Interrupted
                                    {
                                        continue;
                                    }
                                    session.notify_input_closed("write_poll_error");
                                    session.reset_write_queue();
                                    return;
                                }
                                if (pfd.revents & (libc::POLLHUP | libc::POLLERR | libc::POLLNVAL))
                                    != 0
                                {
                                    session.notify_input_closed("write_poll_hup");
                                    session.reset_write_queue();
                                    return;
                                }
                            }
                            Err(err) => {
                                session.notify_input_closed(&format!("write_failed: {err}"));
                                session.reset_write_queue();
                                return;
                            }
                        }
                    }
                }
            });
        if spawned.is_err() {
            self.reset_write_queue();
            self.notify_input_closed("write_drainer_spawn_failed");
        }
    }

    #[cfg(windows)]
    fn enqueue_windows_write(self: &Arc<Self>, data: &[u8]) -> Result<(), String> {
        self.enqueue_windows_write_with_limit(data, MAX_PENDING_WRITE_BYTES, false)
    }

    #[cfg(windows)]
    fn enqueue_windows_control(self: &Arc<Self>, data: &[u8]) -> Result<(), String> {
        self.enqueue_windows_write_with_limit(
            data,
            MAX_PENDING_WRITE_BYTES + CONTROL_WRITE_HEADROOM_BYTES,
            true,
        )
    }

    #[cfg(windows)]
    fn enqueue_windows_write_with_limit(
        self: &Arc<Self>,
        data: &[u8],
        max_pending_bytes: usize,
        priority_front: bool,
    ) -> Result<(), String> {
        const WINDOWS_WRITE_SLICE_BYTES: usize = 8 * 1024;
        let need_spawn = {
            let mut queue = self.write_queue.lock().unwrap_or_else(|e| e.into_inner());
            if queue.queued_bytes.saturating_add(data.len()) > max_pending_bytes {
                if !queue.overflow_warned {
                    queue.overflow_warned = true;
                    eprintln!(
                        "orca-terminal-host: PTY {} Windows write queue saturated ({} bytes pending); dropping overflow write without closing input",
                        self.pty_id, queue.queued_bytes
                    );
                }
                return Err("PTY write buffer full".to_string());
            }
            if !queue.startup_output_ready && Instant::now() >= queue.startup_deadline {
                queue.startup_output_ready = true;
            }
            queue.queued_bytes += data.len();
            if queue.startup_output_ready {
                if priority_front {
                    queue.chunks.push_front(QueuedWrite {
                        bytes: data.to_vec(),
                        deferred_ctrl_c: false,
                    });
                } else {
                    for slice in data.chunks(WINDOWS_WRITE_SLICE_BYTES) {
                        queue.chunks.push_back(QueuedWrite {
                            bytes: slice.to_vec(),
                            deferred_ctrl_c: false,
                        });
                    }
                }
            } else {
                let first_deferred_idx = queue
                    .chunks
                    .iter()
                    .position(|chunk| chunk.deferred_ctrl_c);
                if is_terminal_query_reply(data) {
                    // Always deliver DA1/CPR/OSC replies ahead of deferred startup Ctrl+C so ConPTY never stalls.
                    let insert_at = first_deferred_idx.unwrap_or(queue.chunks.len());
                    queue.chunks.insert(
                        insert_at,
                        QueuedWrite {
                            bytes: data.to_vec(),
                            deferred_ctrl_c: false,
                        },
                    );
                } else if priority_front {
                    let deferred_ctrl_c = data.contains(&0x03);
                    let insert_at = if deferred_ctrl_c {
                        first_deferred_idx.unwrap_or(queue.chunks.len())
                    } else {
                        0
                    };
                    queue.chunks.insert(
                        insert_at,
                        QueuedWrite {
                            bytes: data.to_vec(),
                            deferred_ctrl_c,
                        },
                    );
                } else if first_deferred_idx.is_some() {
                    for slice in data.chunks(WINDOWS_WRITE_SLICE_BYTES) {
                        queue.chunks.push_back(QueuedWrite {
                            bytes: slice.to_vec(),
                            deferred_ctrl_c: true,
                        });
                    }
                } else if let Some(ctrl_c_idx) = data.iter().position(|&b| b == 0x03) {
                    for slice in data[..ctrl_c_idx].chunks(WINDOWS_WRITE_SLICE_BYTES) {
                        queue.chunks.push_back(QueuedWrite {
                            bytes: slice.to_vec(),
                            deferred_ctrl_c: false,
                        });
                    }
                    for slice in data[ctrl_c_idx..].chunks(WINDOWS_WRITE_SLICE_BYTES) {
                        queue.chunks.push_back(QueuedWrite {
                            bytes: slice.to_vec(),
                            deferred_ctrl_c: true,
                        });
                    }
                } else {
                    for slice in data.chunks(WINDOWS_WRITE_SLICE_BYTES) {
                        queue.chunks.push_back(QueuedWrite {
                            bytes: slice.to_vec(),
                            deferred_ctrl_c: false,
                        });
                    }
                }
            }
            if queue.draining {
                self.write_queue_condvar.notify_all();
                false
            } else {
                queue.draining = true;
                true
            }
        };
        if need_spawn {
            let session = Arc::clone(self);
            let spawned = std::thread::Builder::new()
                .name(format!("pty-wdrain-{}", self.pty_id))
                .spawn(move || loop {
                    let maybe_chunk = {
                        let mut queue = session
                            .write_queue
                            .lock()
                            .unwrap_or_else(|e| e.into_inner());
                        loop {
                            if session.disposed.load(Ordering::Acquire)
                                || session.input_closed.load(Ordering::Acquire)
                                || !session.is_alive.load(Ordering::Acquire)
                            {
                                queue.chunks.clear();
                                queue.queued_bytes = 0;
                                queue.draining = false;
                                queue.overflow_warned = false;
                                break None;
                            }
                            if let Some(front) = queue.chunks.front() {
                                if front.deferred_ctrl_c && !queue.startup_output_ready {
                                    let now = Instant::now();
                                    if now < queue.startup_deadline {
                                        let wait =
                                            queue.startup_deadline.saturating_duration_since(now);
                                        let (next_queue, _) = session
                                            .write_queue_condvar
                                            .wait_timeout(queue, wait)
                                            .unwrap_or_else(|e| e.into_inner());
                                        queue = next_queue;
                                        continue;
                                    }
                                    queue.startup_output_ready = true;
                                }
                            }
                            match queue.chunks.pop_front() {
                                Some(chunk) => {
                                    queue.queued_bytes =
                                        queue.queued_bytes.saturating_sub(chunk.bytes.len());
                                    if queue.queued_bytes <= MAX_PENDING_WRITE_BYTES / 2 {
                                        queue.overflow_warned = false;
                                    }
                                    break Some(chunk);
                                }
                                None => {
                                    queue.draining = false;
                                    queue.overflow_warned = false;
                                    break None;
                                }
                            }
                        }
                    };
                    let Some(chunk) = maybe_chunk else {
                        return;
                    };
                    let mut guard = session.writer.lock().unwrap_or_else(|e| e.into_inner());
                    let Some(writer) = guard.as_mut() else {
                        drop(guard);
                        session.notify_input_closed("writer_closed");
                        session.reset_write_queue();
                        return;
                    };
                    if let Err(err) = writer.write_all(&chunk.bytes) {
                        drop(guard);
                        session.notify_input_closed(&format!("write_failed: {err}"));
                        session.reset_write_queue();
                        return;
                    }
                    let _ = writer.flush();
                });
            if spawned.is_err() {
                self.reset_write_queue();
                self.notify_input_closed("write_drainer_spawn_failed");
                return Err("spawn Windows write drainer failed".to_string());
            }
        }
        Ok(())
    }

    #[cfg(windows)]
    fn mark_windows_startup_output_ready(&self) {
        let mut queue = self.write_queue.lock().unwrap_or_else(|e| e.into_inner());
        if !queue.startup_output_ready {
            queue.startup_output_ready = true;
            self.write_queue_condvar.notify_all();
        }
    }

    #[cfg(windows)]
    fn wake_windows_write_drainer(&self) {
        let _queue = self.write_queue.lock().unwrap_or_else(|e| e.into_inner());
        self.write_queue_condvar.notify_all();
    }

    fn reset_write_queue(&self) {
        let mut queue = self.write_queue.lock().unwrap_or_else(|e| e.into_inner());
        queue.chunks.clear();
        queue.queued_bytes = 0;
        queue.draining = false;
        queue.overflow_warned = false;
        #[cfg(windows)]
        self.write_queue_condvar.notify_all();
    }

    pub fn resize(&self, cols: u16, rows: u16, pixels: Option<[u16; 2]>) -> Result<(), String> {
        let cols = cols.max(1);
        let rows = rows.max(1);
        let guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
        let Some(master) = guard.as_ref() else {
            return Ok(());
        };
        #[cfg(unix)]
        master.resize(cols, rows, pixels.unwrap_or_default())?;
        #[cfg(windows)]
        {
            let _ = pixels;
            master.resize(cols, rows)?;
        }
        let mut size_guard = self.size.lock().unwrap_or_else(|e| e.into_inner());
        *size_guard = (cols, rows);
        Ok(())
    }

    pub fn set_paused(&self, paused: bool) {
        let (lock, condvar) = &self.pause_gate;
        let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
        if paused && (state.closed || !self.is_alive.load(Ordering::Acquire)) {
            return;
        }
        state.paused = paused;
        if !paused {
            condvar.notify_all();
        }
    }

    pub fn clear(&self) {
        #[cfg(windows)]
        {
            let guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(master) = guard.as_ref() {
                master.clear();
            }
        }
    }

    pub fn signal(self: &Arc<Self>, signal_name: &str) -> Result<(), String> {
        if !self.is_alive.load(Ordering::Acquire) {
            return Ok(());
        }
        #[cfg(unix)]
        {
            let sig = parse_unix_signal(signal_name)
                .ok_or_else(|| format!("unsupported signal: {signal_name}"))?;
            let target_pgrp = if matches!(
                sig,
                libc::SIGWINCH | libc::SIGINT | libc::SIGTSTP | libc::SIGQUIT
            ) {
                let master_guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
                let master_fd = master_guard.as_ref().map(|m| m.as_raw_fd());
                process_inspect::foreground_pgrp(master_fd).filter(|&pgid| pgid > 1)
            } else {
                None
            };

            if let Some(pgrp) = target_pgrp {
                // SAFETY: signaling the live foreground process group (>1) of our owned PTY.
                let rc = unsafe { libc::kill(-pgrp, sig) };
                if rc == 0 {
                    return Ok(());
                }
            }

            if let Some(pid) = self.pid {
                if self.pid_matches_identity(pid) {
                    // SAFETY: signaling our verified child PID directly (matches node-pty semantics).
                    let _ = unsafe { libc::kill(pid as libc::pid_t, sig) };
                }
            }
            Ok(())
        }
        #[cfg(windows)]
        {
            let normalized = signal_name.trim().to_ascii_uppercase();
            let short = normalized.strip_prefix("SIG").unwrap_or(&normalized);
            match short {
                "WINCH" => {
                    let (cols, rows) = *self.size.lock().unwrap_or_else(|e| e.into_inner());
                    if rows > 1 {
                        let _ = self.resize(cols, rows - 1, None);
                        let _ = self.resize(cols, rows, None);
                    } else if cols > 1 {
                        let _ = self.resize(cols - 1, rows, None);
                        let _ = self.resize(cols, rows, None);
                    }
                    Ok(())
                }
                "INT" => {
                    let _ = self.enqueue_windows_control(&[0x03]);
                    Ok(())
                }
                "TERM" | "KILL" | "HUP" => {
                    self.kill(Some(signal_name));
                    Ok(())
                }
                _ => Err(format!("unsupported signal on Windows: {signal_name}")),
            }
        }
    }

    pub fn kill(&self, signal_name: Option<&str>) {
        if !self.is_alive.load(Ordering::Acquire) {
            return;
        }
        #[cfg(unix)]
        {
            let sig = signal_name
                .and_then(parse_unix_signal)
                .unwrap_or(libc::SIGHUP);
            if let Some(pid) = self.pid {
                if self.pid_matches_identity(pid) {
                    // SAFETY: signaling our verified child PID directly (matching node-pty kill()).
                    let _ = unsafe { libc::kill(pid as libc::pid_t, sig) };
                }
            }
        }
        #[cfg(windows)]
        {
            let _ = signal_name;
            let terminated_job = self.terminate_job();
            if !terminated_job {
                let mut killer = self.killer.lock().unwrap_or_else(|e| e.into_inner());
                killer.kill();
            }
        }
    }

    #[cfg(unix)]
    fn kill_tree_for_dispose(&self, signal_name: Option<&str>) {
        if !self.is_alive.load(Ordering::Acquire) {
            return;
        }
        let sig = signal_name
            .and_then(parse_unix_signal)
            .unwrap_or(libc::SIGHUP);
        let fg_pgid = {
            let master_guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
            let master_fd = master_guard.as_ref().map(|m| m.as_raw_fd());
            process_inspect::foreground_pgrp(master_fd).filter(|&pgid| pgid > 1)
        };
        if let Some(pgrp) = fg_pgid {
            if self.pid.map(|p| p as i32) != Some(pgrp) {
                // SAFETY: signaling the live foreground process group (>1) owned by this PTY.
                let _ = unsafe { libc::kill(-pgrp, sig) };
            }
        }
        if let Some(pid) = self.pid {
            if self.pid_matches_identity(pid) {
                // SAFETY: signaling our verified child process group during teardown.
                let rc = unsafe { libc::kill(-(pid as libc::pid_t), sig) };
                if rc != 0 {
                    // SAFETY: fallback to signaling our verified child PID directly.
                    let _ = unsafe { libc::kill(pid as libc::pid_t, sig) };
                }
            }
        }
    }

    pub fn terminate_job(&self) -> bool {
        #[cfg(windows)]
        {
            let guard = self.job.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(job) = guard.as_ref() {
                return job.terminate();
            }
            false
        }
        #[cfg(not(windows))]
        {
            false
        }
    }

    pub fn list_job_pids(&self) -> Option<Vec<u32>> {
        #[cfg(windows)]
        {
            let guard = self.job.lock().unwrap_or_else(|e| e.into_inner());
            guard.as_ref().and_then(|job| job.list_process_ids())
        }
        #[cfg(not(windows))]
        {
            None
        }
    }

    pub fn inspect(&self) -> InspectResponse {
        let alive = self.is_alive.load(Ordering::Acquire);
        #[cfg(unix)]
        let (fg_pgid, foreground_process, has_children) = if alive {
            let fg_pgid = {
                let guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
                let master_fd = guard.as_ref().map(|m| m.as_raw_fd());
                process_inspect::foreground_pgrp(master_fd)
            };
            let foreground_process =
                process_inspect::foreground_process_name_from_pgid(fg_pgid, self.pid);
            let has_children = self.pid.and_then(|pid| {
                process_inspect::has_child_processes_verified(pid, self.pid_start_identity)
            });
            (fg_pgid, foreground_process, has_children)
        } else {
            (None, None, Some(false))
        };

        #[cfg(not(unix))]
        let (fg_pgid, foreground_process, has_children) = (None, None, None);

        let job_pids = if alive { self.list_job_pids() } else { None };

        InspectResponse {
            pty_id: self.pty_id,
            pid: self.pid,
            alive,
            fg_pgid,
            foreground_process,
            has_children,
            tty: self.pts_name.clone(),
            job_pids,
        }
    }

    pub fn dispose(self: &Arc<Self>) {
        #[cfg(unix)]
        if self.hangup_for_dispose() && self.has_live_dispose_target() {
            schedule_unix_dispose_escalation(self);
        }
        #[cfg(not(unix))]
        let _ = self.hangup_for_dispose();
    }

    /// Disposes a cancelled spawn before I/O starts and reaps its child without emitting PTY events.
    pub fn dispose_cancelled_spawn(self: &Arc<Self>, pending_io: PendingSessionIo) {
        let PendingSessionIo {
            child,
            reader_file,
            emit_data,
        } = pending_io;
        // Close the output pipe BEFORE ClosePseudoConsole on Windows (and close the dup'd master
        // FD on Unix) because no reader thread is running to drain ConPTY during ClosePseudoConsole.
        // Do NOT lock self.writer before self.dispose(): a post-publish write before Shutdown could
        // hold self.writer in pty-wdrain until ClosePseudoConsole breaks the input pipe.
        drop(reader_file);
        drop(emit_data);
        {
            let mut state = self
                .io_start_state
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            *state = IoStartState::Started;
        }
        self.dispose();
        let session = Arc::clone(self);
        let spawned = std::thread::Builder::new()
            .name(format!("pty-reap-{}", self.pty_id))
            .spawn(move || {
                #[cfg(unix)]
                let _ = child.wait();
                #[cfg(windows)]
                let _ = child.wait();
                session.is_alive.store(false, Ordering::Release);
            });
        if spawned.is_err() {
            #[cfg(unix)]
            {
                // Avoid leaking a zombie or cancelling SIGKILL escalation when thread spawn fails.
                self.force_kill_after_dispose();
                self.reap_verified_unix_child_inline();
            }
            self.is_alive.store(false, Ordering::Release);
        }
    }

    #[cfg(unix)]
    fn reap_verified_unix_child_inline(&self) {
        if let Some(pid) = self.pid.filter(|&p| p > 0) {
            if self.pid_matches_identity(pid) {
                let mut status: libc::c_int = 0;
                loop {
                    // SAFETY: pid is our verified child process; waitpid reaps it after SIGKILL.
                    let rc = unsafe { libc::waitpid(pid as libc::pid_t, &mut status, 0) };
                    if rc >= 0 || io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
                        break;
                    }
                }
            }
        }
    }

    #[cfg(unix)]
    fn snapshot_unix_fg_before_hangup(&self) {
        // Snapshot live foreground PGID + identity BEFORE drop_master() so 300ms SIGKILL
        // escalation can still terminate SIGHUP-ignoring foreground child process groups.
        let fg_pgid = {
            let master_guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
            let master_fd = master_guard.as_ref().map(|m| m.as_raw_fd());
            process_inspect::foreground_pgrp(master_fd)
        };
        if let Some(pgrp) = fg_pgid.filter(|&p| p > 1) {
            if self.pid.map(|p| p as i32) != Some(pgrp) {
                let ident = process_inspect::process_start_identity(pgrp as u32);
                let mut snap = self
                    .dispose_fg_snapshot
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if snap.is_none() {
                    *snap = Some((pgrp, ident));
                }
            }
        }
    }

    /// Closes PTY handles and sends SIGHUP on Unix (or terminates job on Windows) so shells can
    /// run HUP/EXIT traps and hang up background jobs before any SIGKILL survivor escalation.
    pub fn hangup_for_dispose(&self) -> bool {
        let deferred_to_start_io = {
            let mut state = self
                .io_start_state
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            match *state {
                IoStartState::NotStarted => {
                    *state = IoStartState::DisposedBeforeStart;
                    true
                }
                IoStartState::Starting => {
                    *state = IoStartState::DisposedWhileStarting;
                    true
                }
                IoStartState::DisposedBeforeStart | IoStartState::DisposedWhileStarting => {
                    return false
                }
                IoStartState::Started => false,
            }
        };
        if deferred_to_start_io {
            self.disposed.store(true, Ordering::Release);
            {
                let (lock, condvar) = &self.pause_gate;
                let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
                state.paused = false;
                state.closed = true;
                condvar.notify_all();
            }
            #[cfg(unix)]
            self.wakeup.wake();
            #[cfg(unix)]
            if self.is_alive.load(Ordering::Acquire) {
                self.snapshot_unix_fg_before_hangup();
                self.kill_tree_for_dispose(Some("SIGHUP"));
            }
            #[cfg(windows)]
            self.wake_windows_write_drainer();
            #[cfg(windows)]
            if self.is_alive.load(Ordering::Acquire) {
                self.kill(Some("SIGKILL"));
            }
            // Defer dropping master (ClosePseudoConsole) until start_io() receives PendingSessionIo
            // and closes reader_file first via dispose_cancelled_spawn().
            return false;
        }
        self.disposed.store(true, Ordering::Release);
        if self.handles_disposed.swap(true, Ordering::AcqRel) {
            return false;
        }
        {
            let (lock, condvar) = &self.pause_gate;
            let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
            state.paused = false;
            state.closed = true;
            condvar.notify_all();
        }
        #[cfg(unix)]
        self.wakeup.wake();

        #[cfg(unix)]
        if self.is_alive.load(Ordering::Acquire) {
            self.snapshot_unix_fg_before_hangup();
            self.kill_tree_for_dispose(Some("SIGHUP"));
        }
        #[cfg(windows)]
        if self.is_alive.load(Ordering::Acquire) {
            self.kill(Some("SIGKILL"));
        }

        // On Windows, drop self.master (ClosePseudoConsole) OUTSIDE self.master lock and BEFORE
        // locking self.writer so pty-wdrain receives ERROR_BROKEN_PIPE and main stdin never blocks.
        #[cfg(windows)]
        self.drop_master();
        {
            let mut writer = self.writer.lock().unwrap_or_else(|e| e.into_inner());
            *writer = None;
        }
        self.reset_write_queue();
        #[cfg(unix)]
        self.drop_master();
        #[cfg(windows)]
        {
            let mut job = self.job.lock().unwrap_or_else(|e| e.into_inner());
            *job = None;
        }
        true
    }

    fn drop_master(&self) {
        let old = self.master.lock().unwrap_or_else(|e| e.into_inner()).take();
        drop(old);
    }

    /// Returns true if either the root child or its snapshotted foreground child group is still live.
    #[cfg(unix)]
    fn has_live_dispose_target(&self) -> bool {
        if self.is_alive() {
            return true;
        }
        let snap = *self
            .dispose_fg_snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let Some((pgrp, expected_ident)) = snap else {
            return false;
        };
        // Match force_kill_after_dispose(): once !is_alive, only escalate a foreground PGID whose
        // identity was verified, avoiding a 300ms no-op stall when expected_ident is None.
        let Some(exp) = expected_ident else {
            return false;
        };
        if process_inspect::process_start_identity(pgrp as u32) != Some(exp) {
            return false;
        }
        // SAFETY: signal 0 probes existence of the verified foreground process group without signaling.
        unsafe { libc::kill(-pgrp, 0) == 0 }
    }

    /// Escalates a previously hung-up session (and its snapshotted foreground child group) to SIGKILL.
    #[cfg(unix)]
    pub fn force_kill_after_dispose(&self) {
        let fg_snapshot = self
            .dispose_fg_snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        if let Some((pgrp, expected_ident)) = fg_snapshot {
            let safe_to_kill = match expected_ident {
                Some(exp) => process_inspect::process_start_identity(pgrp as u32) == Some(exp),
                None => self.is_alive.load(Ordering::Acquire),
            };
            if safe_to_kill {
                // SAFETY: signaling the verified snapshotted foreground child process group.
                let _ = unsafe { libc::kill(-pgrp, libc::SIGKILL) };
            }
        }
        if self.is_alive.load(Ordering::Acquire) {
            self.kill_tree_for_dispose(Some("SIGKILL"));
        }
    }

    #[cfg(unix)]
    fn pid_matches_identity(&self, pid: u32) -> bool {
        match self.pid_start_identity {
            Some(expected) => match process_inspect::process_start_identity(pid) {
                Some(current) => current == expected,
                // Setuid-root macOS login(1) returns EPERM on PROC_PIDTBSDINFO after execve;
                // while our waitpid thread has not reaped the child (is_alive == true), POSIX
                // guarantees the PID cannot be recycled.
                None => self.is_alive.load(Ordering::Acquire),
            },
            None => self.is_alive.load(Ordering::Acquire),
        }
    }

    fn wait_while_paused(&self) -> bool {
        let (lock, condvar) = &self.pause_gate;
        let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
        while state.paused && !state.closed {
            state = condvar.wait(state).unwrap_or_else(|e| e.into_inner());
        }
        !state.closed
    }

    fn notify_input_closed(&self, reason: &str) {
        let newly_closed = !self.input_closed.swap(true, Ordering::AcqRel);
        #[cfg(windows)]
        if newly_closed {
            self.wake_windows_write_drainer();
        }
        if newly_closed
            && !self.disposed.load(Ordering::Acquire)
            && self.is_alive.load(Ordering::Acquire)
        {
            (self.emit_event)(HostEvent::InputClosed {
                pty_id: self.pty_id,
                reason: reason.to_string(),
            });
        }
    }

    fn handle_child_exited(&self, exit_code: u32, signal: Option<u32>) {
        self.is_alive.store(false, Ordering::Release);
        {
            // Unpause the reader on all platforms so exit cannot stall in wait_while_paused()
            // (set_paused already rejects new pauses once !is_alive). On Windows also mark
            // closed=true so run_windows_reader drains while ClosePseudoConsole closes the pipe.
            let (lock, condvar) = &self.pause_gate;
            let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
            state.paused = false;
            #[cfg(windows)]
            {
                state.closed = true;
            }
            condvar.notify_all();
        }
        #[cfg(unix)]
        self.wakeup.wake();
        #[cfg(windows)]
        {
            self.wake_windows_write_drainer();
            // Drop self.master outside its mutex and BEFORE locking self.writer to break any
            // blocked WriteFile in pty-wdrain.
            self.drop_master();
            {
                let mut writer = self.writer.lock().unwrap_or_else(|e| e.into_inner());
                *writer = None;
            }
        }
        let emit_now = {
            let mut coord = self.exit_coord.lock().unwrap_or_else(|e| e.into_inner());
            coord.child_exit = Some((exit_code, signal));
            if coord.reader_done && !coord.exit_emitted {
                coord.exit_emitted = true;
                Some((exit_code, signal))
            } else {
                None
            }
        };
        if let Some((code, sig)) = emit_now {
            self.finish_and_emit_exit(code, sig);
        }
    }

    fn handle_reader_done(&self) {
        if self.is_alive.load(Ordering::Acquire) {
            self.notify_input_closed("master_eof");
        }
        let emit_now = {
            let mut coord = self.exit_coord.lock().unwrap_or_else(|e| e.into_inner());
            coord.reader_done = true;
            if let Some((code, sig)) = coord.child_exit {
                if !coord.exit_emitted {
                    coord.exit_emitted = true;
                    Some((code, sig))
                } else {
                    None
                }
            } else {
                None
            }
        };
        if let Some((code, sig)) = emit_now {
            self.finish_and_emit_exit(code, sig);
        }
    }

    fn finish_and_emit_exit(&self, exit_code: u32, signal: Option<u32>) {
        #[cfg(windows)]
        self.drop_master();
        {
            let mut writer = self.writer.lock().unwrap_or_else(|e| e.into_inner());
            *writer = None;
        }
        #[cfg(unix)]
        self.drop_master();
        #[cfg(windows)]
        {
            let mut job = self.job.lock().unwrap_or_else(|e| e.into_inner());
            *job = None;
        }
        (self.on_exit_cleanup)(self.pty_id, self as *const PtySession as usize);
        (self.emit_event)(HostEvent::Exit {
            pty_id: self.pty_id,
            exit_code,
            signal,
        });
        release_allocator_memory();
    }

    #[cfg(unix)]
    fn run_unix_reader(&self, mut reader_file: std::fs::File, emit_data: DataCallback) {
        let read_fd = reader_file.as_raw_fd();
        let wakeup_fd = self.wakeup.read_fd;
        let mut buf = vec![0u8; READ_BUF_SIZE];
        let mut post_exit_deadline: Option<Instant> = None;
        let mut post_exit_hard_deadline: Option<Instant> = None;

        loop {
            if self.disposed.load(Ordering::Acquire) {
                break;
            }
            if !self.wait_while_paused() {
                break;
            }

            let timeout_ms = if !self.is_alive.load(Ordering::Acquire) {
                let now = Instant::now();
                let hard =
                    *post_exit_hard_deadline.get_or_insert_with(|| now + POST_EXIT_DRAIN_MAX);
                let deadline = *post_exit_deadline
                    .get_or_insert_with(|| (now + POST_EXIT_DRAIN_GRACE).min(hard));
                let remaining = deadline.saturating_duration_since(now);
                if remaining.is_zero() {
                    break;
                }
                remaining.as_millis().min(50) as i32
            } else {
                -1
            };

            let mut pfds = [
                libc::pollfd {
                    fd: read_fd,
                    events: libc::POLLIN,
                    revents: 0,
                },
                libc::pollfd {
                    fd: wakeup_fd,
                    events: libc::POLLIN,
                    revents: 0,
                },
            ];
            // SAFETY: both FDs remain owned and open for the duration of this loop.
            let rc = unsafe { libc::poll(pfds.as_mut_ptr(), 2, timeout_ms) };
            if rc < 0 {
                let err = io::Error::last_os_error();
                if err.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                break;
            }
            if rc == 0 {
                if !self.is_alive.load(Ordering::Acquire) {
                    break;
                }
                continue;
            }
            if (pfds[1].revents & libc::POLLIN) != 0 {
                self.wakeup.drain();
            }
            if (pfds[0].revents & (libc::POLLIN | libc::POLLHUP | libc::POLLERR | libc::POLLNVAL))
                != 0
            {
                let mut eof = false;
                loop {
                    if self.disposed.load(Ordering::Acquire) {
                        eof = true;
                        break;
                    }
                    match reader_file.read(&mut buf) {
                        Ok(0) => {
                            eof = true;
                            break;
                        }
                        Ok(n) => {
                            let fg_pgid =
                                process_inspect::foreground_pgrp(Some(read_fd)).unwrap_or(0);
                            if fg_pgid > 0 {
                                self.last_fg_pgid.store(fg_pgid, Ordering::Release);
                            }
                            emit_data(self.pty_id, fg_pgid, &buf[..n]);
                            if !self.is_alive.load(Ordering::Acquire) {
                                let now = Instant::now();
                                let hard = *post_exit_hard_deadline
                                    .get_or_insert_with(|| now + POST_EXIT_DRAIN_MAX);
                                if now >= hard {
                                    eof = true;
                                    break;
                                }
                                post_exit_deadline = Some((now + POST_EXIT_DRAIN_GRACE).min(hard));
                            }
                            if !self.wait_while_paused() {
                                eof = true;
                                break;
                            }
                        }
                        Err(ref err) if err.kind() == io::ErrorKind::Interrupted => continue,
                        Err(ref err) if err.kind() == io::ErrorKind::WouldBlock => break,
                        Err(_) => {
                            eof = true;
                            break;
                        }
                    }
                }
                if eof {
                    break;
                }
            }
        }

        drop(reader_file);
        self.handle_reader_done();
    }

    #[cfg(windows)]
    fn run_windows_reader(&self, mut reader: std::fs::File, emit_data: DataCallback) {
        let mut buf = vec![0u8; READ_BUF_SIZE];
        let mut startup_scanner = Some(StartupVisibleOutputScanner::default());
        // Keep draining until ConPTY closes the output pipe (Ok(0) / Err) even after dispose(),
        // because ClosePseudoConsole blocks until the output pipe is drained.
        loop {
            if !self.disposed.load(Ordering::Acquire) && !self.wait_while_paused() {
                // Pause gate closed during dispose(): continue draining silently until EOF.
            }
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if let Some(scanner) = startup_scanner.as_mut() {
                        if scanner.feed(&buf[..n]) {
                            startup_scanner = None;
                            self.mark_windows_startup_output_ready();
                        }
                    }
                    if !self.disposed.load(Ordering::Acquire) {
                        emit_data(self.pty_id, 0, &buf[..n]);
                    }
                }
                Err(ref err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
        drop(reader);
        self.handle_reader_done();
    }
}

#[cfg(unix)]
struct UnixDisposeReaperState {
    // Store strong Arcs so dispose_fg_snapshot survives if the shell exits on SIGHUP before 300ms.
    queue: Vec<(Instant, Arc<PtySession>)>,
    in_flight: usize,
    running: bool,
}

#[cfg(unix)]
fn unix_dispose_reaper() -> &'static (Mutex<UnixDisposeReaperState>, Condvar) {
    use std::sync::OnceLock;
    static REAPER: OnceLock<(Mutex<UnixDisposeReaperState>, Condvar)> = OnceLock::new();
    REAPER.get_or_init(|| {
        (
            Mutex::new(UnixDisposeReaperState {
                queue: Vec::new(),
                in_flight: 0,
                running: false,
            }),
            Condvar::new(),
        )
    })
}

#[cfg(unix)]
fn schedule_unix_dispose_escalation(session: &Arc<PtySession>) {
    let pair = unix_dispose_reaper();
    let deadline = Instant::now() + DISPOSE_HANGUP_GRACE;
    let fallback_kill = {
        let mut state = pair.0.lock().unwrap_or_else(|e| e.into_inner());
        state.queue.push((deadline, Arc::clone(session)));
        pair.1.notify_all();
        if !state.running {
            state.running = true;
            let spawned = std::thread::Builder::new()
                .name("pty-dispose-reaper".to_string())
                .spawn(move || loop {
                    let expired = {
                        let mut st = pair.0.lock().unwrap_or_else(|e| e.into_inner());
                        let now = Instant::now();
                        let mut expired = Vec::new();
                        let mut earliest: Option<Instant> = None;
                        let mut remaining = Vec::with_capacity(st.queue.len());
                        for (dl, s) in st.queue.drain(..) {
                            if !s.has_live_dispose_target() {
                                continue;
                            }
                            if now >= dl {
                                expired.push(s);
                            } else {
                                earliest = Some(earliest.map_or(dl, |e| e.min(dl)));
                                remaining.push((dl, s));
                            }
                        }
                        st.queue = remaining;
                        if expired.is_empty() {
                            let Some(target) = earliest else {
                                st.running = false;
                                pair.1.notify_all();
                                return;
                            };
                            let wait = target
                                .saturating_duration_since(now)
                                .min(Duration::from_millis(25));
                            let (next_st, _) = pair
                                .1
                                .wait_timeout(st, wait)
                                .unwrap_or_else(|e| e.into_inner());
                            drop(next_st);
                            continue;
                        }
                        st.in_flight += 1;
                        expired
                    };
                    for s in expired {
                        s.force_kill_after_dispose();
                    }
                    let mut st = pair.0.lock().unwrap_or_else(|e| e.into_inner());
                    st.in_flight = st.in_flight.saturating_sub(1);
                    pair.1.notify_all();
                });
            if spawned.is_err() {
                state.running = false;
                state.queue.pop().map(|(_, s)| s)
            } else {
                None
            }
        } else {
            None
        }
    };
    if let Some(s) = fallback_kill {
        s.force_kill_after_dispose();
    }
}

/// Drains all pending Unix dispose escalations plus `extra` sessions before bridge shutdown exits.
#[cfg(unix)]
pub fn drain_pending_dispose_escalations(extra: &[Arc<PtySession>]) {
    let pair = unix_dispose_reaper();
    let extra_deadline = Instant::now() + DISPOSE_HANGUP_GRACE;
    let mut pending: Vec<(Instant, Arc<PtySession>)> = extra
        .iter()
        .map(|session| (extra_deadline, Arc::clone(session)))
        .collect();
    loop {
        {
            let mut st = pair.0.lock().unwrap_or_else(|e| e.into_inner());
            if !st.queue.is_empty() {
                pair.1.notify_all();
                pending.extend(std::mem::take(&mut st.queue));
            } else if pending.is_empty() {
                while st.in_flight > 0 && st.queue.is_empty() {
                    st = pair.1.wait(st).unwrap_or_else(|e| e.into_inner());
                }
                if st.queue.is_empty() {
                    break;
                }
                pending.extend(std::mem::take(&mut st.queue));
            }
        }
        let now = Instant::now();
        let mut next_wait: Option<Instant> = None;
        let mut still_waiting = Vec::with_capacity(pending.len());
        for (dl, s) in pending {
            if !s.has_live_dispose_target() {
                continue;
            }
            if now >= dl {
                s.force_kill_after_dispose();
            } else {
                next_wait = Some(next_wait.map_or(dl, |e| e.min(dl)));
                still_waiting.push((dl, s));
            }
        }
        pending = still_waiting;
        if let Some(target) = next_wait {
            let sleep_dur = target
                .saturating_duration_since(Instant::now())
                .min(Duration::from_millis(10));
            if !sleep_dur.is_zero() {
                std::thread::sleep(sleep_dur);
            }
        }
    }
}

#[cfg(unix)]
fn parse_unix_signal(name: &str) -> Option<libc::c_int> {
    let trimmed = name.trim();
    if let Ok(num) = trimmed.parse::<libc::c_int>() {
        return (num > 0 && num < 64).then_some(num);
    }
    let normalized = trimmed.to_ascii_uppercase();
    let short = normalized.strip_prefix("SIG").unwrap_or(&normalized);
    match short {
        "HUP" => Some(libc::SIGHUP),
        "INT" => Some(libc::SIGINT),
        "QUIT" => Some(libc::SIGQUIT),
        "ABRT" => Some(libc::SIGABRT),
        "KILL" => Some(libc::SIGKILL),
        "USR1" => Some(libc::SIGUSR1),
        "USR2" => Some(libc::SIGUSR2),
        "PIPE" => Some(libc::SIGPIPE),
        "ALRM" => Some(libc::SIGALRM),
        "TERM" => Some(libc::SIGTERM),
        "CONT" => Some(libc::SIGCONT),
        "STOP" => Some(libc::SIGSTOP),
        "TSTP" => Some(libc::SIGTSTP),
        "WINCH" => Some(libc::SIGWINCH),
        _ => None,
    }
}

fn release_allocator_memory() {
    #[cfg(target_os = "macos")]
    {
        extern "C" {
            fn malloc_zone_pressure_relief(zone: *mut libc::c_void, goal: usize) -> usize;
        }
        // SAFETY: passing null zone asks macOS libmalloc to purge free pages across all zones.
        unsafe {
            let _ = malloc_zone_pressure_relief(std::ptr::null_mut(), 0);
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    #[test]
    fn write_queue_overflow_does_not_latch_input_closed_and_recovers_after_drain() {
        let input_closed_events = Arc::new(AtomicUsize::new(0));
        let input_closed_ref = Arc::clone(&input_closed_events);
        let output = Arc::new(Mutex::new(Vec::<u8>::new()));
        let output_ref = Arc::clone(&output);

        let req = SpawnRequest {
            pty_id: 9001,
            file: "/bin/sh".to_string(),
            args: vec![
                "-c".to_string(),
                // Pause reading so master writes saturate the kernel + 16 MiB userspace queue,
                // then drain all input quickly via grep until the post-recovery marker arrives.
                "stty raw -echo; echo READY; sleep 0.4; grep -m1 -q RECOVERED_OK && echo GOT:RECOVERED_OK".to_string(),
            ],
            cwd: None,
            env: None,
            name: Some("xterm-256color".to_string()),
            cols: 80,
            rows: 24,
            #[cfg(unix)]
            pixels: None,
            active_process_limit: None,
            conpty_dll_path: None,
            prefer_system_conpty: false,
            meta: None,
        };

        let emit_data: DataCallback = Arc::new(move |_pty_id, _fg, bytes| {
            output_ref.lock().unwrap().extend_from_slice(bytes);
        });
        let emit_event: EventCallback = Arc::new(move |ev| {
            if let HostEvent::InputClosed { reason, .. } = ev {
                if reason == "write_queue_overflow" {
                    input_closed_ref.fetch_add(1, Ordering::SeqCst);
                }
            }
        });
        let on_cleanup: Arc<dyn Fn(u32, usize) + Send + Sync> = Arc::new(|_, _| {});

        let (session, _resp, pending) =
            PtySession::spawn(req, emit_data, emit_event, on_cleanup).expect("spawn failed");
        session.start_io(pending);

        // Wait for shell to set raw mode and print READY before flooding.
        let ready_deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < ready_deadline {
            let text = String::from_utf8_lossy(&output.lock().unwrap()).into_owned();
            if text.contains("READY") {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }

        // Flood >18 MiB in 1 MiB newline-terminated chunks while the child is still sleeping.
        let mut chunk = vec![b'A'; 1024 * 1024];
        for i in (1023..chunk.len()).step_by(1024) {
            chunk[i] = b'\n';
        }
        let mut saw_overflow = false;
        for _ in 0..22 {
            if let Err(err) = session.write_raw(&chunk) {
                assert!(err.contains("write buffer full"), "unexpected error: {err}");
                saw_overflow = true;
                break;
            }
        }
        assert!(saw_overflow, "expected write queue to hit 16 MiB cap");
        assert!(
            !session.input_closed.load(Ordering::Acquire),
            "transient write_queue_overflow must NOT latch input_closed"
        );
        assert_eq!(
            input_closed_events.load(Ordering::SeqCst),
            0,
            "transient write_queue_overflow must NOT emit InputClosed event"
        );

        // Wait for the child to drain the queued bytes and recover below the 16 MiB cap.
        let drain_deadline = Instant::now() + Duration::from_secs(10);
        let mut recovered = false;
        while Instant::now() < drain_deadline {
            if session.write_raw(b"\nRECOVERED_OK\n").is_ok() {
                recovered = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        assert!(recovered, "write_raw should succeed again once drainer empties queue");

        let echo_deadline = Instant::now() + Duration::from_secs(10);
        let mut saw_marker = false;
        while Instant::now() < echo_deadline {
            let text = String::from_utf8_lossy(&output.lock().unwrap()).into_owned();
            if text.contains("GOT:RECOVERED_OK") {
                saw_marker = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        session.dispose();
        assert!(saw_marker, "PTY input must remain usable after write queue overflow");
        assert_eq!(input_closed_events.load(Ordering::SeqCst), 0);
    }
}
