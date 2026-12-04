use crate::process_inspect;
#[cfg(windows)]
use crate::windows_conpty::{
    spawn_windows_conpty, WinConPtyChild, WinConPtyKiller, WinConPtyMaster,
};
#[cfg(unix)]
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::io::{self, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
#[cfg(unix)]
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::unix::io::{AsRawFd, FromRawFd, RawFd};

const READ_BUF_SIZE: usize = 64 * 1024;
const MAX_PENDING_WRITE_BYTES: usize = 16 * 1024 * 1024;
#[cfg(unix)]
const WRITE_DRAIN_POLL_TIMEOUT_MS: i32 = 100;
#[cfg(unix)]
const DISPOSE_HANGUP_GRACE: Duration = Duration::from_millis(300);
#[cfg(unix)]
const POST_EXIT_DRAIN_GRACE: Duration = Duration::from_millis(50);
#[cfg(unix)]
const POST_EXIT_DRAIN_MAX: Duration = Duration::from_millis(500);

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnRequest {
    pub pty_id: u32,
    pub file: String,
    #[serde(default)]
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub env: Option<Vec<(String, String)>>,
    pub cols: u16,
    pub rows: u16,
    #[serde(default)]
    pub active_process_limit: Option<u32>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnResponse {
    pub pty_id: u32,
    pub pid: u32,
    pub pts_name: Option<String>,
    pub pid_start_identity: Option<u64>,
    pub has_job: bool,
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

#[derive(Debug, Serialize)]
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
        let mut fds = [0 as libc::c_int; 2];
        // SAFETY: fds is a valid 2-element array for pipe(2).
        if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
            return Err(io::Error::last_os_error());
        }
        for &fd in &fds {
            // SAFETY: setting FD_CLOEXEC and O_NONBLOCK on our newly created pipe FDs.
            unsafe {
                let flags = libc::fcntl(fd, libc::F_GETFD);
                if flags >= 0 {
                    libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC);
                }
                let fl = libc::fcntl(fd, libc::F_GETFL);
                if fl >= 0 {
                    libc::fcntl(fd, libc::F_SETFL, fl | libc::O_NONBLOCK);
                }
            }
        }
        Ok(Self {
            read_fd: fds[0],
            write_fd: fds[1],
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
}

#[derive(Default)]
struct WriteQueue {
    chunks: VecDeque<QueuedWrite>,
    queued_bytes: usize,
    draining: bool,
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
    child: Box<dyn portable_pty::Child + Send + Sync>,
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
    // Strict lock order: writer -> write_queue -> master -> size -> killer -> job
    writer: Mutex<Option<PtyWriter>>,
    write_queue: Mutex<WriteQueue>,
    #[cfg(unix)]
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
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
        let cols = req.cols.max(1);
        let rows = req.rows.max(1);

        #[cfg(unix)]
        let (master, pts_name, writer_file, reader_file, wakeup, child) = {
            let _ = req.active_process_limit;
            let pty_system = native_pty_system();
            let pair = pty_system
                .openpty(PtySize {
                    rows,
                    cols,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .map_err(|err| format!("openpty failed: {err}"))?;

            let master_fd = pair
                .master
                .as_raw_fd()
                .ok_or_else(|| "PTY master has no raw file descriptor".to_string())?;
            enable_pty_iutf8(master_fd);
            let pts_name = process_inspect::pty_slave_path(master_fd);
            let writer_file = dup_nonblocking_cloexec(master_fd)
                .map_err(|err| format!("dup PTY writer FD failed: {err}"))?;
            let reader_file = dup_nonblocking_cloexec(master_fd)
                .map_err(|err| format!("dup PTY reader FD failed: {err}"))?;
            let wakeup =
                WakeupPipe::new().map_err(|err| format!("create PTY wakeup pipe failed: {err}"))?;

            let mut cmd = CommandBuilder::new(&req.file);
            for arg in &req.args {
                cmd.arg(arg);
            }
            if let Some(ref cwd) = req.cwd {
                if !cwd.is_empty() {
                    let meta = std::fs::metadata(cwd)
                        .map_err(|err| format!("working directory '{}' unavailable: {err}", cwd))?;
                    if !meta.is_dir() {
                        return Err(format!("working directory '{}' is not a directory", cwd));
                    }
                    cmd.cwd(cwd);
                }
            }
            if let Some(ref env_pairs) = req.env {
                cmd.env_clear();
                for (key, value) in env_pairs {
                    cmd.env(key, value);
                }
            }
            if let Some(ref cwd) = req.cwd {
                if !cwd.is_empty() {
                    // Mirror node-pty unixTerminal.js: preserve logical symlinked cwd in $PWD.
                    cmd.env("PWD", cwd);
                }
            }

            let child = pair
                .slave
                .spawn_command(cmd)
                .map_err(|err| format!("spawn_command failed for '{}': {err}", req.file))?;
            drop(pair.slave);
            (
                pair.master,
                pts_name,
                writer_file,
                reader_file,
                wakeup,
                child,
            )
        };

        #[cfg(windows)]
        let (master, pts_name, writer_file, reader_file, child, job) = {
            let (master, reader_file, writer_file, child, job) = spawn_windows_conpty(
                &req.file,
                &req.args,
                req.cwd.as_deref(),
                req.env.as_deref(),
                cols,
                rows,
                req.active_process_limit,
            )?;
            (master, None::<String>, writer_file, reader_file, child, job)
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
            writer: Mutex::new(Some(writer_file)),
            write_queue: Mutex::new(WriteQueue::default()),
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
            pty_id: req.pty_id,
            pid: pid.unwrap_or(0),
            pts_name,
            pid_start_identity,
            has_job,
        };
        Ok((session, response, pending_io))
    }

    #[cfg(unix)]
    pub fn is_alive(&self) -> bool {
        self.is_alive.load(Ordering::Acquire)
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
        #[cfg(unix)]
        let mut child = pending.child;
        #[cfg(windows)]
        let child = pending.child;
        {
            let session_ref = Arc::clone(self);
            let wait_res = std::thread::Builder::new()
                .name(format!("pty-wait-{pty_id}"))
                .spawn(move || {
                    #[cfg(unix)]
                    let (exit_code, signal) = match child.wait() {
                        Ok(status) => extract_exit_status(&status),
                        Err(_) => (1, None),
                    };
                    #[cfg(windows)]
                    let (exit_code, signal) = (child.wait(), None);
                    session_ref.handle_child_exited(exit_code, signal);
                });
            if wait_res.is_err() {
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
                    let master_fd = master_guard.as_ref().and_then(|m| m.as_raw_fd());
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
                if queue.queued_bytes.saturating_add(data.len()) > MAX_PENDING_WRITE_BYTES {
                    drop(queue);
                    self.notify_input_closed("write_queue_overflow");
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
                    let master_fd = master_guard.as_ref().and_then(|m| m.as_raw_fd());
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
                        drop(queue);
                        self.notify_input_closed("write_queue_overflow");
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
                                Some(chunk)
                            }
                            None => {
                                queue.draining = false;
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
                                let master_fd = master_guard.as_ref().and_then(|m| m.as_raw_fd());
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
                                let _ =
                                    unsafe { libc::poll(&mut pfd, 1, WRITE_DRAIN_POLL_TIMEOUT_MS) };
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
        let need_spawn = {
            let mut queue = self.write_queue.lock().unwrap_or_else(|e| e.into_inner());
            if queue.queued_bytes.saturating_add(data.len()) > MAX_PENDING_WRITE_BYTES {
                drop(queue);
                self.notify_input_closed("write_queue_overflow");
                return Err("PTY write buffer full".to_string());
            }
            queue.queued_bytes += data.len();
            queue.chunks.push_back(QueuedWrite {
                bytes: data.to_vec(),
            });
            if queue.draining {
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
                                Some(chunk)
                            }
                            None => {
                                queue.draining = false;
                                None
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

    fn reset_write_queue(&self) {
        let mut queue = self.write_queue.lock().unwrap_or_else(|e| e.into_inner());
        queue.chunks.clear();
        queue.queued_bytes = 0;
        queue.draining = false;
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        let cols = cols.max(1);
        let rows = rows.max(1);
        let guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
        let Some(master) = guard.as_ref() else {
            return Ok(());
        };
        #[cfg(unix)]
        master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|err| format!("resize failed: {err}"))?;
        #[cfg(windows)]
        master.resize(cols, rows)?;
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
            let (cols, rows) = *self.size.lock().unwrap_or_else(|e| e.into_inner());
            let _ = self.resize(cols, rows);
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
            let target_pgrp = if matches!(sig, libc::SIGWINCH | libc::SIGINT | libc::SIGTSTP) {
                let master_guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
                let master_fd = master_guard.as_ref().and_then(|m| m.as_raw_fd());
                process_inspect::foreground_pgrp(master_fd)
            } else {
                None
            };

            if let Some(pgrp) = target_pgrp {
                // SAFETY: signaling the live foreground process group of our owned PTY.
                let rc = unsafe { libc::kill(-pgrp, sig) };
                if rc == 0 {
                    return Ok(());
                }
            }

            if let Some(pid) = self.pid {
                if self.pid_matches_identity(pid) {
                    // SAFETY: signaling the verified process group of our owned child PID.
                    let rc = unsafe { libc::kill(-(pid as libc::pid_t), sig) };
                    if rc != 0 {
                        // SAFETY: fallback to signaling the verified child PID directly.
                        let _ = unsafe { libc::kill(pid as libc::pid_t, sig) };
                    }
                }
            }
            Ok(())
        }
        #[cfg(windows)]
        {
            if signal_name.eq_ignore_ascii_case("SIGWINCH")
                || signal_name.eq_ignore_ascii_case("WINCH")
            {
                let (cols, rows) = *self.size.lock().unwrap_or_else(|e| e.into_inner());
                if rows > 1 {
                    let _ = self.resize(cols, rows - 1);
                    let _ = self.resize(cols, rows);
                }
                return Ok(());
            }
            if signal_name.eq_ignore_ascii_case("SIGINT") {
                let _ = self.enqueue_windows_write(&[0x03]);
                return Ok(());
            }
            self.kill(Some(signal_name));
            Ok(())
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
            let fg_pgid = {
                let master_guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
                let master_fd = master_guard.as_ref().and_then(|m| m.as_raw_fd());
                process_inspect::foreground_pgrp(master_fd)
            };
            if let Some(pgrp) = fg_pgid {
                if self.pid.map(|p| p as i32) != Some(pgrp) {
                    // SAFETY: signaling the live foreground process group owned by this PTY.
                    let _ = unsafe { libc::kill(-pgrp, sig) };
                }
            }
            if let Some(pid) = self.pid {
                if self.pid_matches_identity(pid) {
                    // SAFETY: signaling our verified child process group.
                    let rc = unsafe { libc::kill(-(pid as libc::pid_t), sig) };
                    if rc != 0 {
                        // SAFETY: fallback to signaling our verified child PID directly.
                        let _ = unsafe { libc::kill(pid as libc::pid_t, sig) };
                    }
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
                let master_fd = guard.as_ref().and_then(|m| m.as_raw_fd());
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
            #[cfg(unix)]
            mut child,
            #[cfg(windows)]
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
                // SAFETY: pid is our verified child process; waitpid reaps it after SIGKILL.
                let _ = unsafe { libc::waitpid(pid as libc::pid_t, &mut status, 0) };
            }
        }
    }

    #[cfg(unix)]
    fn snapshot_unix_fg_before_hangup(&self) {
        // Snapshot live foreground PGID + identity BEFORE drop_master() so 300ms SIGKILL
        // escalation can still terminate SIGHUP-ignoring foreground child process groups.
        let fg_pgid = {
            let master_guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
            let master_fd = master_guard.as_ref().and_then(|m| m.as_raw_fd());
            process_inspect::foreground_pgrp(master_fd)
        };
        if let Some(pgrp) = fg_pgid.filter(|&p| p > 0) {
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
                self.kill(Some("SIGHUP"));
            }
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
            self.kill(Some("SIGHUP"));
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
            self.kill(Some("SIGKILL"));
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
            None => true,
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
        if !self.input_closed.swap(true, Ordering::AcqRel)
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
        // Keep draining until ConPTY closes the output pipe (Ok(0) / Err) even after dispose(),
        // because ClosePseudoConsole blocks until the output pipe is drained.
        loop {
            if !self.disposed.load(Ordering::Acquire) && !self.wait_while_paused() {
                // Pause gate closed during dispose(): continue draining silently until EOF.
            }
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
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
fn enable_pty_iutf8(fd: RawFd) {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        // SAFETY: termios is a plain C struct initialized by tcgetattr on our owned PTY master FD.
        let mut termios: libc::termios = unsafe { std::mem::zeroed() };
        // SAFETY: fd is our open PTY master descriptor.
        if unsafe { libc::tcgetattr(fd, &mut termios) } == 0 {
            termios.c_iflag |= libc::IUTF8;
            // SAFETY: applying IUTF8 flag to our owned PTY master descriptor.
            let _ = unsafe { libc::tcsetattr(fd, libc::TCSANOW, &termios) };
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let _ = fd;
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
    let mut pending: Vec<(Instant, Arc<PtySession>)> = {
        let mut st = pair.0.lock().unwrap_or_else(|e| e.into_inner());
        pair.1.notify_all();
        std::mem::take(&mut st.queue)
    };
    let extra_deadline = Instant::now() + DISPOSE_HANGUP_GRACE;
    for session in extra {
        pending.push((extra_deadline, Arc::clone(session)));
    }
    while !pending.is_empty() {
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
    // Wait for any batch already popped by pty-dispose-reaper to finish its SIGKILL calls.
    let mut st = pair.0.lock().unwrap_or_else(|e| e.into_inner());
    while st.in_flight > 0 {
        st = pair.1.wait(st).unwrap_or_else(|e| e.into_inner());
    }
}

#[cfg(unix)]
fn dup_nonblocking_cloexec(fd: RawFd) -> io::Result<std::fs::File> {
    // SAFETY: duplicating an open PTY master descriptor with FD_CLOEXEC set atomically.
    let dup_fd = unsafe { libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, 0) };
    if dup_fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: setting O_NONBLOCK on our newly duplicated descriptor.
    let flags = unsafe { libc::fcntl(dup_fd, libc::F_GETFL) };
    if flags >= 0 {
        // SAFETY: applying O_NONBLOCK to our own descriptor.
        let _ = unsafe { libc::fcntl(dup_fd, libc::F_SETFL, flags | libc::O_NONBLOCK) };
    }
    // SAFETY: dup_fd is a freshly created, exclusively owned descriptor.
    Ok(unsafe { std::fs::File::from_raw_fd(dup_fd) })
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

#[cfg(unix)]
fn extract_exit_status(status: &portable_pty::ExitStatus) -> (u32, Option<u32>) {
    if let Some(sig_str) = status.signal() {
        let sig_num = parse_portable_pty_signal_string(sig_str);
        return (0, Some(sig_num));
    }
    (status.exit_code(), None)
}

#[cfg(unix)]
fn parse_portable_pty_signal_string(sig_str: &str) -> u32 {
    if let Some(rest) = sig_str.strip_prefix("Signal ") {
        if let Ok(num) = rest.trim().parse::<u32>() {
            return num;
        }
    }
    #[cfg(unix)]
    {
        for sig in 1..=31 {
            // SAFETY: libc::strsignal returns a static C string pointer (or null) for valid signal numbers.
            let ptr = unsafe { libc::strsignal(sig) };
            if !ptr.is_null() {
                // SAFETY: strsignal returned a non-null NUL-terminated string.
                let text = unsafe { std::ffi::CStr::from_ptr(ptr) }.to_string_lossy();
                if text == sig_str {
                    return sig as u32;
                }
            }
        }
    }
    1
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
