use crate::emulator::HeadlessEmulator;
#[cfg(unix)]
use crate::handover::{AdoptedChildKiller, HandoverSessionMeta};
use crate::process_inspect;
use crate::windows_pwsh::{self, is_powershell_family, shell_base_name};
use crate::protocol::{
    CreateOrAttachPayload, PendingOutputRecord, SessionInfo, TakePendingOutputResult,
    TerminalSnapshot, TerminalVisibleProjectionSnapshot, MAX_TERMINAL_COLS, MAX_TERMINAL_ROWS,
};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde_json::Value;
use std::collections::HashSet;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

const MAX_PENDING_OUTPUT_BYTES: usize = 2 * 1024 * 1024;
const MAX_PENDING_RECORDS: usize = 4096;
const PAUSE_FAILSAFE: Duration = Duration::from_secs(5);

pub type StreamSink = Arc<dyn Fn(StreamEvent) + Send + Sync>;
pub type ExitCallback = Arc<dyn Fn(&str, &str, i32) + Send + Sync>;

#[cfg(unix)]
pub struct UnixProcessObservation {
    pub observation_epoch: u64,
    pub shell_pid: Option<u32>,
    pub shell_start_identity: Option<u64>,
    pub tty: Option<String>,
    pub foreground_pgrp: Option<i32>,
    pub foreground_process: Option<String>,
    pub foreground_process_start_identity: Option<u64>,
    pub has_bg_children: bool,
}

pub enum StreamEvent {
    Data {
        session_id: String,
        data: String,
        seq: u64,
        utf16_len: usize,
    },
    Exit {
        session_id: String,
        code: i32,
        incarnation_id: String,
    },
    SessionBackgroundMarker {
        session_id: String,
        background: bool,
    },
}

/// Single lock owning emulator, output_seq, and pending checkpoint records so snapshots
/// and incremental drains are strictly atomic with zero sequence/grid tearing.
struct SessionOutputState {
    emulator: HeadlessEmulator,
    output_seq: u64,
    pending_records: Vec<PendingOutputRecord>,
    pending_bytes: usize,
    pending_seq: u64,
    pending_overflowed: bool,
}

impl SessionOutputState {
    fn push_output(&mut self, text: &str) {
        if self.pending_overflowed || text.is_empty() {
            return;
        }
        if self.pending_bytes + text.len() > MAX_PENDING_OUTPUT_BYTES
            || self.pending_records.len() >= MAX_PENDING_RECORDS
        {
            self.pending_records.clear();
            self.pending_records.shrink_to_fit();
            self.pending_bytes = 0;
            self.pending_overflowed = true;
            return;
        }
        self.pending_bytes += text.len();
        if let Some(PendingOutputRecord::Output { data }) = self.pending_records.last_mut() {
            data.push_str(text);
        } else {
            self.pending_records.push(PendingOutputRecord::Output {
                data: text.to_string(),
            });
        }
    }

    fn push_resize(&mut self, cols: u16, rows: u16) {
        if self.pending_overflowed {
            return;
        }
        if self.pending_records.len() >= MAX_PENDING_RECORDS {
            self.pending_records.clear();
            self.pending_records.shrink_to_fit();
            self.pending_bytes = 0;
            self.pending_overflowed = true;
            return;
        }
        if let Some(PendingOutputRecord::Resize {
            cols: prev_c,
            rows: prev_r,
        }) = self.pending_records.last_mut()
        {
            *prev_c = cols;
            *prev_r = rows;
        } else {
            self.pending_records
                .push(PendingOutputRecord::Resize { cols, rows });
        }
    }

    fn push_clear(&mut self) {
        if self.pending_overflowed {
            return;
        }
        if self.pending_records.len() >= MAX_PENDING_RECORDS {
            self.pending_records.clear();
            self.pending_records.shrink_to_fit();
            self.pending_bytes = 0;
            self.pending_overflowed = true;
            return;
        }
        self.pending_records.push(PendingOutputRecord::Clear);
    }
}

enum PtyMasterHandle {
    Portable(Box<dyn MasterPty + Send>),
    #[cfg(unix)]
    Adopted(std::os::fd::OwnedFd),
}

impl PtyMasterHandle {
    fn resize(&self, size: PtySize) -> Result<(), String> {
        match self {
            Self::Portable(m) => m
                .resize(size)
                .map_err(|err| format!("PTY resize failed: {err}")),
            #[cfg(unix)]
            Self::Adopted(fd) => {
                use std::os::fd::AsRawFd;
                let ws = libc::winsize {
                    ws_row: size.rows,
                    ws_col: size.cols,
                    ws_xpixel: size.pixel_width,
                    ws_ypixel: size.pixel_height,
                };
                // SAFETY: fd is a live PTY master FD and ws is a valid winsize struct.
                let rc = unsafe { libc::ioctl(fd.as_raw_fd(), libc::TIOCSWINSZ, &ws) };
                if rc != 0 {
                    return Err(format!("PTY resize failed: {}", std::io::Error::last_os_error()));
                }
                Ok(())
            }
        }
    }

    #[cfg(unix)]
    fn as_raw_fd(&self) -> Option<std::os::fd::RawFd> {
        use std::os::fd::AsRawFd;
        match self {
            Self::Portable(m) => m.as_raw_fd(),
            Self::Adopted(fd) => Some(fd.as_raw_fd()),
        }
    }
}

struct PauseState {
    paused: bool,
    parked: bool,
}

#[cfg(unix)]
struct WakeupPipe {
    read_fd: std::os::fd::OwnedFd,
    write_fd: std::os::fd::OwnedFd,
}

#[cfg(unix)]
impl WakeupPipe {
    fn new() -> Option<Self> {
        use std::os::fd::FromRawFd;
        let mut fds = [-1i32; 2];
        // SAFETY: fds is a valid 2-element array for pipe(2).
        if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
            return None;
        }
        for &fd in &fds {
            // SAFETY: fd is a freshly created pipe descriptor.
            unsafe {
                libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC);
                let flags = libc::fcntl(fd, libc::F_GETFL);
                if flags >= 0 {
                    libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK);
                }
            }
        }
        // SAFETY: fds[0] and fds[1] are valid owned descriptors from pipe(2).
        let (read_fd, write_fd) = unsafe {
            (
                std::os::fd::OwnedFd::from_raw_fd(fds[0]),
                std::os::fd::OwnedFd::from_raw_fd(fds[1]),
            )
        };
        Some(Self { read_fd, write_fd })
    }

    fn wake(&self) {
        use std::os::fd::AsRawFd;
        let b = [1u8; 1];
        // SAFETY: write_fd is a valid non-blocking pipe write end.
        unsafe {
            let _ = libc::write(self.write_fd.as_raw_fd(), b.as_ptr().cast(), 1);
        }
    }

    fn drain(&self) {
        use std::os::fd::AsRawFd;
        let mut buf = [0u8; 64];
        loop {
            // SAFETY: read_fd is a valid non-blocking pipe read end.
            let n = unsafe { libc::read(self.read_fd.as_raw_fd(), buf.as_mut_ptr().cast(), buf.len()) };
            if n <= 0 {
                break;
            }
        }
    }

    /// Blocks in poll(2) until either `master_fd` is readable/HUP (returns true) or wakeup fired (returns false).
    fn wait_readable_or_wakeup(&self, master_fd: std::os::fd::RawFd) -> bool {
        use std::os::fd::AsRawFd;
        let mut pfds = [
            libc::pollfd {
                fd: master_fd,
                events: libc::POLLIN,
                revents: 0,
            },
            libc::pollfd {
                fd: self.read_fd.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            },
        ];
        loop {
            // SAFETY: pfds is a valid 2-element pollfd array.
            let rc = unsafe { libc::poll(pfds.as_mut_ptr(), 2, -1) };
            if rc < 0 {
                let err = std::io::Error::last_os_error();
                if err.kind() == std::io::ErrorKind::Interrupted {
                    continue;
                }
                return true;
            }
            if (pfds[1].revents & (libc::POLLIN | libc::POLLHUP | libc::POLLERR | libc::POLLNVAL))
                != 0
            {
                self.drain();
                return false;
            }
            if pfds[0].revents != 0 {
                return true;
            }
        }
    }
}

pub struct PtySession {
    pub session_id: String,
    pub incarnation_id: String,
    pub pid: Option<u32>,
    #[cfg(unix)]
    pid_start_identity: Option<u64>,
    pub created_at: u64,
    pub launch_agent: Option<String>,
    pub pane_key: Option<String>,
    pub wsl_distro: Option<String>,
    pub history_seeded: bool,
    launch_note: Mutex<Option<Value>>,
    attached_clients: Mutex<HashSet<(String, u64)>>,
    is_alive: AtomicBool,
    handed_over: AtomicBool,
    startup_query_authority: AtomicBool,
    pause_gate: (Mutex<PauseState>, Condvar),
    #[cfg(unix)]
    wakeup: Option<WakeupPipe>,
    background_gate: Mutex<bool>,
    output: Mutex<SessionOutputState>,
    master: Mutex<Option<PtyMasterHandle>>,
    writer: Mutex<Box<dyn Write + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
}

impl PtySession {
    pub fn spawn(
        req: &CreateOrAttachPayload,
        history_seed: Option<&str>,
        sink: StreamSink,
        on_exit: ExitCallback,
    ) -> Result<Arc<Self>, String> {
        let cols = req.cols.clamp(1, MAX_TERMINAL_COLS);
        let rows = req.rows.clamp(1, MAX_TERMINAL_ROWS);
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|err| format!("openpty failed: {err}"))?;

        let wsl_distro = resolve_wsl_distro(req);
        let (shell, shell_args, shell_fell_back) = resolve_shell(req, wsl_distro.as_deref());
        let pane_key = req
            .env
            .as_ref()
            .and_then(|env| env.get("ORCA_PANE_KEY").cloned());
        let build_command = |program: &str, args: &[String]| {
            let mut cmd = CommandBuilder::new(program);
            for arg in args {
                cmd.arg(arg);
            }
            if wsl_distro.is_none() {
                if let Some(ref cwd) = req.cwd {
                    if !cwd.is_empty() {
                        cmd.cwd(cwd);
                    }
                }
            }
            if let Some(ref to_delete) = req.env_to_delete {
                for key in to_delete {
                    cmd.env_remove(key);
                }
            }
            cmd.env("TERM", "xterm-256color");
            cmd.env("COLORTERM", "truecolor");
            if let Some(ref extra_env) = req.env {
                for (k, v) in extra_env {
                    cmd.env(k, v);
                }
            }
            if shell_fell_back {
                cmd.env("SHELL", program);
            }
            cmd
        };
        let mut child = match pair.slave.spawn_command(build_command(&shell, &shell_args)) {
            Ok(child) => child,
            Err(err) => match windows_pwsh::powershell_spawn_fallback(
                &shell,
                std::env::var("SystemRoot").ok().as_deref(),
            )
            .filter(|_| cfg!(windows))
            {
                // Node's chain also retries inbox PowerShell, so a missing pwsh never leaves a dead tab.
                Some(fallback) => {
                    pair.slave
                        .spawn_command(build_command(
                            &fallback,
                            &powershell_fallback_args(req.command.as_deref()),
                        ))
                        .map_err(|retry| {
                            format!("spawn PTY command failed: {err}; {fallback} fallback: {retry}")
                        })?
                }
                None => return Err(format!("spawn PTY command failed: {err}")),
            },
        };
        let pid = child.process_id();
        let killer = child.clone_killer();
        let mut reader = match pair.master.try_clone_reader() {
            Ok(r) => r,
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("clone PTY reader failed: {err}"));
            }
        };
        // On Unix, dup the master FD into a plain File instead of portable-pty's take_writer(),
        // because portable-pty's UnixMasterWriter::drop writes "\n<VEOF>" (Ctrl-D) into the PTY,
        // which would terminate a live shell during SCM_RIGHTS handover.
        #[cfg(unix)]
        let writer: Box<dyn Write + Send> = {
            let dup_fd = pair
                .master
                .as_raw_fd()
                .ok_or_else(|| "PTY master missing raw fd".to_string())
                .and_then(|raw| {
                    // SAFETY: raw is a live PTY master descriptor owned by pair.master.
                    let fd = unsafe { libc::fcntl(raw, libc::F_DUPFD_CLOEXEC, 0) };
                    if fd < 0 {
                        Err(format!(
                            "dup PTY writer fd failed: {}",
                            std::io::Error::last_os_error()
                        ))
                    } else {
                        Ok(fd)
                    }
                });
            match dup_fd {
                Ok(fd) => {
                    use std::os::fd::FromRawFd;
                    // Enable O_NONBLOCK on the shared master file description so XOFF/SIGSTOP never blocks write().
                    // SAFETY: fd is a freshly dup'd FD_CLOEXEC descriptor.
                    unsafe {
                        let flags = libc::fcntl(fd, libc::F_GETFL);
                        if flags >= 0 && (flags & libc::O_NONBLOCK) == 0 {
                            libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK);
                        }
                        Box::new(std::fs::File::from_raw_fd(fd))
                    }
                }
                Err(err) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(err);
                }
            }
        };
        #[cfg(not(unix))]
        let writer = match pair.master.take_writer() {
            Ok(w) => w,
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("take PTY writer failed: {err}"));
            }
        };

        let mut emulator = HeadlessEmulator::new(cols, rows, req.cwd.clone());
        let history_seeded = if let Some(seed) = history_seed {
            if !seed.is_empty() {
                emulator.feed(seed.as_bytes());
                true
            } else {
                false
            }
        } else {
            false
        };

        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        #[cfg(unix)]
        let pid_start_identity = pid.and_then(process_inspect::process_start_identity);
        let incarnation_id = Uuid::new_v4().to_string();
        let session = Arc::new(Self {
            session_id: req.session_id.clone(),
            incarnation_id: incarnation_id.clone(),
            pid,
            #[cfg(unix)]
            pid_start_identity,
            created_at: now_ms,
            launch_agent: req.launch_agent.clone(),
            pane_key,
            wsl_distro,
            history_seeded,
            launch_note: Mutex::new(None),
            attached_clients: Mutex::new(HashSet::new()),
            is_alive: AtomicBool::new(true),
            handed_over: AtomicBool::new(false),
            startup_query_authority: AtomicBool::new(cfg!(windows)),
            pause_gate: (
                Mutex::new(PauseState {
                    paused: false,
                    parked: false,
                }),
                Condvar::new(),
            ),
            #[cfg(unix)]
            wakeup: WakeupPipe::new(),
            background_gate: Mutex::new(false),
            output: Mutex::new(SessionOutputState {
                emulator,
                output_seq: 0,
                pending_records: Vec::new(),
                pending_bytes: 0,
                pending_seq: 0,
                pending_overflowed: false,
            }),
            master: Mutex::new(Some(PtyMasterHandle::Portable(pair.master))),
            writer: Mutex::new(writer),
            killer: Mutex::new(killer),
        });

        #[cfg(windows)]
        let win_exit_code = {
            let code_slot: Arc<Mutex<Option<i32>>> = Arc::new(Mutex::new(None));
            let code_writer = code_slot.clone();
            let sess_wait = session.clone();
            let _ = thread::Builder::new()
                .name(format!("orca-wait-{}", req.session_id))
                .spawn(move || {
                    let code = child
                        .wait()
                        .map(|status| status.exit_code() as i32)
                        .unwrap_or(0);
                    if let Ok(mut slot) = code_writer.lock() {
                        *slot = Some(code);
                    }
                    // Give ConPTY a brief moment to flush final output bytes before closing the pseudo-console.
                    thread::sleep(Duration::from_millis(40));
                    if let Ok(mut m) = sess_wait.master.lock() {
                        *m = None;
                    }
                });
            code_slot
        };

        #[cfg(windows)]
        let win_ready = Arc::new((Mutex::new(false), Condvar::new()));
        #[cfg(windows)]
        let win_ready_reader = win_ready.clone();

        let session_ref = session.clone();
        let session_id = req.session_id.clone();
        let spawn_res = thread::Builder::new()
            .name(format!("orca-pty-{session_id}"))
            .spawn(move || {
                let mut buf = [0u8; 16 * 1024];
                let mut utf8_carry: Vec<u8> = Vec::new();
                let mut query_carry: Vec<u8> = Vec::new();
                loop {
                    if session_ref.handed_over.load(Ordering::Acquire) {
                        break;
                    }
                    {
                        let (lock, cv) = &session_ref.pause_gate;
                        if let Ok(mut state) = lock.lock() {
                            if state.paused && session_ref.is_alive.load(Ordering::Acquire) {
                                state.parked = true;
                                cv.notify_all();
                                let deadline = Instant::now() + PAUSE_FAILSAFE;
                                while state.paused
                                    && session_ref.is_alive.load(Ordering::Acquire)
                                    && !session_ref.handed_over.load(Ordering::Acquire)
                                {
                                    let remaining = deadline.saturating_duration_since(Instant::now());
                                    if remaining.is_zero() {
                                        state.paused = false;
                                        break;
                                    }
                                    let (guard, timeout) = cv
                                        .wait_timeout(state, remaining)
                                        .unwrap_or_else(|e| e.into_inner());
                                    state = guard;
                                    if timeout.timed_out() {
                                        state.paused = false;
                                        break;
                                    }
                                }
                                state.parked = false;
                            }
                        }
                    }
                    if session_ref.handed_over.load(Ordering::Acquire) {
                        break;
                    }
                    #[cfg(unix)]
                    if let Some(ref wakeup) = session_ref.wakeup {
                        let master_fd = session_ref
                            .master
                            .lock()
                            .ok()
                            .and_then(|m| m.as_ref().and_then(PtyMasterHandle::as_raw_fd));
                        if let Some(fd) = master_fd {
                            if !wakeup.wait_readable_or_wakeup(fd) {
                                continue;
                            }
                        }
                    }
                    match reader.read(&mut buf) {
                        Ok(0) => break,
                        Err(ref err)
                            if matches!(
                                err.kind(),
                                std::io::ErrorKind::Interrupted | std::io::ErrorKind::WouldBlock
                            ) =>
                        {
                            continue;
                        }
                        Err(_) => break,
                        Ok(n) => {
                            let raw_chunk = &buf[..n];
                            let filtered_buf: Vec<u8>;
                            let chunk: &[u8] = if session_ref
                                .startup_query_authority
                                .load(Ordering::Acquire)
                            {
                                // Answer and strip ConPTY startup CPR/DA1 queries before a renderer attaches so
                                // Windows ConPTY does not stall AND xterm.js does not send duplicate replies
                                // into PowerShell PSReadLine stdin.
                                let (filtered, answer_cpr, answer_da1) =
                                    filter_startup_queries(&mut query_carry, raw_chunk);
                                if answer_cpr {
                                    let _ = session_ref.write_raw(b"\x1b[1;1R");
                                }
                                if answer_da1 {
                                    let _ = session_ref.write_raw(b"\x1b[?1;2c");
                                }
                                filtered_buf = filtered;
                                &filtered_buf
                            } else if !query_carry.is_empty() {
                                let mut combined = std::mem::take(&mut query_carry);
                                combined.extend_from_slice(raw_chunk);
                                filtered_buf = combined;
                                &filtered_buf
                            } else {
                                raw_chunk
                            };
                            #[cfg(windows)]
                            {
                                let (lock, cv) = &*win_ready_reader;
                                if let Ok(mut ready) = lock.lock() {
                                    if !*ready {
                                        *ready = true;
                                        cv.notify_all();
                                    }
                                }
                            }
                            let text = decode_utf8_stream(&mut utf8_carry, chunk);
                            let utf16_len = text.encode_utf16().count();
                            let seq = if let Ok(mut out) = session_ref.output.lock() {
                                out.emulator.feed(chunk);
                                out.output_seq = out.output_seq.saturating_add(utf16_len as u64);
                                out.push_output(&text);
                                out.output_seq
                            } else {
                                0
                            };
                            if !text.is_empty() {
                                sink(StreamEvent::Data {
                                    session_id: session_id.clone(),
                                    data: text,
                                    seq,
                                    utf16_len,
                                });
                            }
                        }
                    }
                }
                if !utf8_carry.is_empty() {
                    let tail = String::from_utf8_lossy(&utf8_carry).into_owned();
                    let utf16_len = tail.encode_utf16().count();
                    let seq = if let Ok(mut out) = session_ref.output.lock() {
                        out.output_seq = out.output_seq.saturating_add(utf16_len as u64);
                        out.push_output(&tail);
                        out.output_seq
                    } else {
                        0
                    };
                    sink(StreamEvent::Data {
                        session_id: session_id.clone(),
                        data: tail,
                        seq,
                        utf16_len,
                    });
                }
                if session_ref.handed_over.load(Ordering::Acquire) {
                    drop(session_ref);
                    release_allocator_memory();
                    return;
                }
                #[cfg(unix)]
                let exit_code = child
                    .wait()
                    .map(|status| status.exit_code() as i32)
                    .unwrap_or(0);
                #[cfg(windows)]
                {
                    let (lock, cv) = &*win_ready_reader;
                    if let Ok(mut ready) = lock.lock() {
                        if !*ready {
                            *ready = true;
                            cv.notify_all();
                        }
                    }
                }
                #[cfg(windows)]
                let exit_code = win_exit_code
                    .lock()
                    .ok()
                    .and_then(|g| *g)
                    .unwrap_or(0);
                session_ref.is_alive.store(false, Ordering::Release);
                on_exit(&session_id, &incarnation_id, exit_code);
                // Drop the last Arc<PtySession> (freeing the VT grid) before returning pages to the OS.
                drop(session_ref);
                sink(StreamEvent::Exit {
                    session_id,
                    code: exit_code,
                    incarnation_id,
                });
                release_allocator_memory();
            });

        if let Err(err) = spawn_res {
            session.kill();
            return Err(format!("spawn PTY reader thread failed: {err}"));
        }

        // Wait briefly for ConPTY's first output / startup DA1 announcement so the input reader
        // is initialized before createOrAttach returns and the first typed keystroke is never lost.
        #[cfg(windows)]
        {
            let (lock, cv) = &*win_ready;
            let deadline = Instant::now() + Duration::from_secs(4);
            if let Ok(mut ready) = lock.lock() {
                while !*ready {
                    let remaining = deadline.saturating_duration_since(Instant::now());
                    if remaining.is_zero() {
                        break;
                    }
                    let (guard, timeout) = cv
                        .wait_timeout(ready, remaining)
                        .unwrap_or_else(|e| e.into_inner());
                    ready = guard;
                    if timeout.timed_out() {
                        break;
                    }
                }
            }
        }

        // Typed after ConPTY's first output; see is_typed_cmd_startup_command.
        #[cfg(windows)]
        if let Some(command) = req
            .command
            .as_deref()
            .filter(|c| is_typed_cmd_startup_command(&shell, c))
        {
            let _ = session.write_raw(format!("{command}\r").as_bytes());
        }

        Ok(session)
    }

    /// Adopts a live PTY master FD transferred via SCM_RIGHTS without interrupting the child process.
    #[cfg(unix)]
    pub fn adopt_from_fd(
        fd: std::os::fd::OwnedFd,
        meta: HandoverSessionMeta,
        sink: StreamSink,
        on_exit: ExitCallback,
    ) -> Result<Arc<Self>, String> {
        let cols = meta.cols.clamp(1, MAX_TERMINAL_COLS);
        let rows = meta.rows.clamp(1, MAX_TERMINAL_ROWS);
        // Enable O_NONBLOCK on the adopted PTY master FD so XOFF/SIGSTOP never wedges write_raw().
        {
            use std::os::fd::AsRawFd;
            // SAFETY: fd is a valid owned PTY master descriptor.
            unsafe {
                let flags = libc::fcntl(fd.as_raw_fd(), libc::F_GETFL);
                if flags >= 0 && (flags & libc::O_NONBLOCK) == 0 {
                    libc::fcntl(fd.as_raw_fd(), libc::F_SETFL, flags | libc::O_NONBLOCK);
                }
            }
        }
        let reader_fd = fd
            .try_clone()
            .map_err(|err| format!("clone adopted PTY reader failed: {err}"))?;
        let writer_fd = fd
            .try_clone()
            .map_err(|err| format!("clone adopted PTY writer failed: {err}"))?;
        let mut reader = std::fs::File::from(reader_fd);
        let writer: Box<dyn Write + Send> = Box::new(std::fs::File::from(writer_fd));
        let master = PtyMasterHandle::Adopted(fd);
        let pid_start_identity = meta
            .pid_start_identity
            .or_else(|| meta.pid.and_then(process_inspect::process_start_identity));
        let killer: Box<dyn ChildKiller + Send + Sync> = Box::new(AdoptedChildKiller {
            pid: meta.pid,
            start_identity: pid_start_identity,
        });

        let mut emulator = HeadlessEmulator::new(cols, rows, meta.cwd.clone());
        if !meta.scrollback_ansi.is_empty() {
            emulator.feed(meta.scrollback_ansi.as_bytes());
        }
        if !meta.snapshot_ansi.is_empty() {
            emulator.feed(meta.snapshot_ansi.as_bytes());
        }
        if !meta.rehydrate_sequences.is_empty() {
            emulator.feed(meta.rehydrate_sequences.as_bytes());
        }

        let initial_utf8_carry = meta.utf8_carry;
        let session_id = meta.session_id.clone();
        let incarnation_id = meta.incarnation_id.clone();
        let session = Arc::new(Self {
            session_id: session_id.clone(),
            incarnation_id: incarnation_id.clone(),
            pid: meta.pid,
            pid_start_identity,
            created_at: meta.created_at,
            launch_agent: meta.launch_agent,
            pane_key: meta.pane_key,
            wsl_distro: None,
            history_seeded: !meta.snapshot_ansi.is_empty(),
            launch_note: Mutex::new(meta.launch_note),
            attached_clients: Mutex::new(HashSet::new()),
            is_alive: AtomicBool::new(true),
            handed_over: AtomicBool::new(false),
            startup_query_authority: AtomicBool::new(false),
            pause_gate: (
                Mutex::new(PauseState {
                    paused: false,
                    parked: false,
                }),
                Condvar::new(),
            ),
            #[cfg(unix)]
            wakeup: WakeupPipe::new(),
            background_gate: Mutex::new(false),
            output: Mutex::new(SessionOutputState {
                emulator,
                output_seq: meta.output_sequence,
                pending_records: Vec::new(),
                pending_bytes: 0,
                pending_seq: 0,
                pending_overflowed: false,
            }),
            master: Mutex::new(Some(master)),
            writer: Mutex::new(writer),
            killer: Mutex::new(killer),
        });

        let session_ref = session.clone();
        let spawn_res = thread::Builder::new()
            .name(format!("orca-pty-{session_id}"))
            .spawn(move || {
                let mut buf = [0u8; 16 * 1024];
                let mut utf8_carry: Vec<u8> = initial_utf8_carry;
                loop {
                    if session_ref.handed_over.load(Ordering::Acquire) {
                        break;
                    }
                    {
                        let (lock, cv) = &session_ref.pause_gate;
                        if let Ok(mut state) = lock.lock() {
                            if state.paused && session_ref.is_alive.load(Ordering::Acquire) {
                                state.parked = true;
                                cv.notify_all();
                                let deadline = Instant::now() + PAUSE_FAILSAFE;
                                while state.paused
                                    && session_ref.is_alive.load(Ordering::Acquire)
                                    && !session_ref.handed_over.load(Ordering::Acquire)
                                {
                                    let remaining =
                                        deadline.saturating_duration_since(Instant::now());
                                    if remaining.is_zero() {
                                        state.paused = false;
                                        break;
                                    }
                                    let (guard, timeout) = cv
                                        .wait_timeout(state, remaining)
                                        .unwrap_or_else(|e| e.into_inner());
                                    state = guard;
                                    if timeout.timed_out() {
                                        state.paused = false;
                                        break;
                                    }
                                }
                                state.parked = false;
                            }
                        }
                    }
                    if session_ref.handed_over.load(Ordering::Acquire) {
                        break;
                    }
                    if let Some(ref wakeup) = session_ref.wakeup {
                        let master_fd = session_ref
                            .master
                            .lock()
                            .ok()
                            .and_then(|m| m.as_ref().and_then(PtyMasterHandle::as_raw_fd));
                        if let Some(fd) = master_fd {
                            if !wakeup.wait_readable_or_wakeup(fd) {
                                continue;
                            }
                        }
                    }
                    match reader.read(&mut buf) {
                        Ok(0) => break,
                        Err(ref err)
                            if matches!(
                                err.kind(),
                                std::io::ErrorKind::Interrupted | std::io::ErrorKind::WouldBlock
                            ) =>
                        {
                            continue;
                        }
                        Err(_) => break,
                        Ok(n) => {
                            let chunk = &buf[..n];
                            let text = decode_utf8_stream(&mut utf8_carry, chunk);
                            let utf16_len = text.encode_utf16().count();
                            let seq = if let Ok(mut out) = session_ref.output.lock() {
                                out.emulator.feed(chunk);
                                out.output_seq = out.output_seq.saturating_add(utf16_len as u64);
                                out.push_output(&text);
                                out.output_seq
                            } else {
                                0
                            };
                            if !text.is_empty() {
                                sink(StreamEvent::Data {
                                    session_id: session_id.clone(),
                                    data: text,
                                    seq,
                                    utf16_len,
                                });
                            }
                        }
                    }
                }
                if session_ref.handed_over.load(Ordering::Acquire) {
                    drop(session_ref);
                    release_allocator_memory();
                    return;
                }
                if !utf8_carry.is_empty() {
                    let tail = String::from_utf8_lossy(&utf8_carry).into_owned();
                    let utf16_len = tail.encode_utf16().count();
                    let seq = if let Ok(mut out) = session_ref.output.lock() {
                        out.output_seq = out.output_seq.saturating_add(utf16_len as u64);
                        out.push_output(&tail);
                        out.output_seq
                    } else {
                        0
                    };
                    sink(StreamEvent::Data {
                        session_id: session_id.clone(),
                        data: tail,
                        seq,
                        utf16_len,
                    });
                }
                session_ref.is_alive.store(false, Ordering::Release);
                on_exit(&session_id, &incarnation_id, 0);
                drop(session_ref);
                sink(StreamEvent::Exit {
                    session_id,
                    code: 0,
                    incarnation_id,
                });
                release_allocator_memory();
            });

        if let Err(err) = spawn_res {
            session.is_alive.store(false, Ordering::Release);
            return Err(format!("spawn adopted PTY reader thread failed: {err}"));
        }
        Ok(session)
    }

    #[cfg(unix)]
    pub fn prepare_handover(&self) -> Option<(std::os::fd::RawFd, HandoverSessionMeta)> {
        if !self.is_alive() {
            return None;
        }
        // Pause the reader thread and wake it out of poll(2) so zero bytes can be read after snapshot.
        let (lock, cv) = &self.pause_gate;
        if let Ok(mut state) = lock.lock() {
            state.paused = true;
            if let Some(ref wakeup) = self.wakeup {
                wakeup.wake();
            }
            let deadline = Instant::now() + Duration::from_millis(500);
            while !state.parked && self.is_alive.load(Ordering::Acquire) {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                let (guard, _) = cv
                    .wait_timeout(state, remaining)
                    .unwrap_or_else(|e| e.into_inner());
                state = guard;
            }
        }
        let fd = self
            .master
            .lock()
            .ok()
            .and_then(|m| m.as_ref().and_then(|inner| inner.as_raw_fd()))?;
        let snap = self.get_snapshot(None);
        let meta = HandoverSessionMeta {
            session_id: self.session_id.clone(),
            incarnation_id: self.incarnation_id.clone(),
            pid: self.pid,
            pid_start_identity: self.pid_start_identity,
            cols: snap.cols,
            rows: snap.rows,
            created_at: self.created_at,
            cwd: snap.cwd,
            launch_agent: self.launch_agent.clone(),
            pane_key: self.pane_key.clone(),
            launch_note: self.launch_note(),
            snapshot_ansi: snap.snapshot_ansi,
            scrollback_ansi: snap.scrollback_ansi,
            rehydrate_sequences: snap.rehydrate_sequences,
            utf8_carry: Vec::new(),
            output_sequence: snap.output_sequence.unwrap_or(0),
            agent_owners: Vec::new(),
        };
        Some((fd, meta))
    }

    /// Completes live handover: releases our master FD without signaling the child process.
    #[cfg(unix)]
    pub fn finish_handover(&self) {
        self.handed_over.store(true, Ordering::Release);
        self.is_alive.store(false, Ordering::Release);
        if let Ok(mut master) = self.master.lock() {
            *master = None;
        }
        self.set_paused(false);
        if let Some(ref wakeup) = self.wakeup {
            wakeup.wake();
        }
    }

    #[cfg(unix)]
    pub fn abort_handover(&self) {
        self.set_paused(false);
    }

    pub fn is_alive(&self) -> bool {
        self.is_alive.load(Ordering::Acquire)
    }

    pub fn attach_client(&self, client_id: &str, conn_id: u64) {
        if let Ok(mut clients) = self.attached_clients.lock() {
            clients.insert((client_id.to_string(), conn_id));
        }
    }

    pub fn detach_client(&self, client_id: &str, conn_id: u64) {
        if let Ok(mut clients) = self.attached_clients.lock() {
            clients.remove(&(client_id.to_string(), conn_id));
        }
    }

    pub fn has_attached_clients(&self) -> bool {
        self.attached_clients
            .lock()
            .ok()
            .is_some_and(|clients| !clients.is_empty())
    }

    pub fn write_raw(&self, bytes: &[u8]) -> Result<(), String> {
        #[cfg(unix)]
        {
            // Non-blocking write with 2s per-stall POLLOUT timeout: prevents XOFF (Ctrl-S) or a
            // SIGSTOPped child from wedging the control socket when the kernel TTY buffer fills.
            let master_fd = self
                .master
                .lock()
                .ok()
                .and_then(|m| m.as_ref().and_then(PtyMasterHandle::as_raw_fd));
            if let Some(fd) = master_fd {
                let mut writer = self
                    .writer
                    .lock()
                    .map_err(|_| "PTY writer lock poisoned".to_string())?;
                let mut offset = 0usize;
                let mut stall_deadline = Instant::now() + Duration::from_secs(2);
                while offset < bytes.len() {
                    match writer.write(&bytes[offset..]) {
                        Ok(0) => return Err("PTY write returned 0 bytes".to_string()),
                        Ok(n) => {
                            offset += n;
                            stall_deadline = Instant::now() + Duration::from_secs(2);
                        }
                        Err(ref err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                        Err(ref err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                            let remaining_ms = stall_deadline
                                .saturating_duration_since(Instant::now())
                                .as_millis()
                                .min(i32::MAX as u128) as i32;
                            if remaining_ms == 0 {
                                return Err(
                                    "PTY write timed out (child input buffer full)".to_string(),
                                );
                            }
                            let mut pfd = libc::pollfd {
                                fd,
                                events: libc::POLLOUT,
                                revents: 0,
                            };
                            // SAFETY: pfd is a valid 1-element pollfd for the live PTY master FD.
                            let rc = unsafe { libc::poll(&mut pfd, 1, remaining_ms) };
                            if rc < 0 {
                                let poll_err = std::io::Error::last_os_error();
                                if poll_err.kind() == std::io::ErrorKind::Interrupted {
                                    continue;
                                }
                                return Err(format!("PTY poll(POLLOUT) failed: {poll_err}"));
                            }
                            if rc == 0 {
                                return Err(
                                    "PTY write timed out (child input buffer full)".to_string(),
                                );
                            }
                        }
                        Err(err) => return Err(format!("PTY write failed: {err}")),
                    }
                }
                return Ok(());
            }
        }
        let mut writer = self
            .writer
            .lock()
            .map_err(|_| "PTY writer lock poisoned".to_string())?;
        writer
            .write_all(bytes)
            .map_err(|err| format!("PTY write failed: {err}"))?;
        writer
            .flush()
            .map_err(|err| format!("PTY flush failed: {err}"))
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        let cols = cols.clamp(1, MAX_TERMINAL_COLS);
        let rows = rows.clamp(1, MAX_TERMINAL_ROWS);
        if let Ok(master_guard) = self.master.lock() {
            if let Some(master) = master_guard.as_ref() {
                master.resize(PtySize {
                    rows,
                    cols,
                    pixel_width: 0,
                    pixel_height: 0,
                })?;
            }
        }
        if let Ok(mut out) = self.output.lock() {
            out.emulator.resize(cols, rows);
            out.push_resize(cols, rows);
        }
        Ok(())
    }

    pub fn kill(&self) {
        let was_alive = self.is_alive.swap(false, Ordering::AcqRel);
        self.set_paused(false);
        #[cfg(unix)]
        if was_alive {
            if let Some(pid) = self.pid.filter(|&p| p > 0 && p <= i32::MAX as u32) {
                let identity_matches = self
                    .pid_start_identity
                    .is_some_and(|exp| process_inspect::process_start_identity(pid) == Some(exp));
                if identity_matches {
                    // Signal the entire PTY process group so grandchildren don't hold the slave FD open.
                    // SAFETY: pid and start_identity were verified to match this session's root process.
                    unsafe {
                        libc::kill(-(pid as libc::pid_t), libc::SIGHUP);
                        libc::kill(-(pid as libc::pid_t), libc::SIGTERM);
                    }
                }
            }
        }
        let _ = was_alive;
        if let Ok(mut killer) = self.killer.lock() {
            let _ = killer.kill();
        }
    }

    pub fn send_signal(&self, sig_name: &str) {
        if !self.is_alive() {
            return;
        }
        #[cfg(unix)]
        {
            let sig = match sig_name {
                "SIGWINCH" => libc::SIGWINCH,
                "SIGINT" => libc::SIGINT,
                "SIGTERM" => libc::SIGTERM,
                "SIGKILL" => libc::SIGKILL,
                "SIGHUP" => libc::SIGHUP,
                "SIGQUIT" => libc::SIGQUIT,
                "SIGTSTP" => libc::SIGTSTP,
                "SIGCONT" => libc::SIGCONT,
                _ => return,
            };
            // Target the foreground process group for interactive signals (SIGWINCH/SIGINT),
            // falling back to the session's process group.
            let target_pgrp = if matches!(sig, libc::SIGWINCH | libc::SIGINT | libc::SIGTSTP) {
                self.master
                    .lock()
                    .ok()
                    .and_then(|m| m.as_ref().and_then(|inner| process_inspect::foreground_pgrp(inner.as_raw_fd())))
            } else {
                None
            };
            if let Some(pgrp) = target_pgrp {
                // SAFETY: pgrp is a positive foreground process group id from tcgetpgrp.
                unsafe {
                    libc::kill(-pgrp, sig);
                }
            } else if let Some(pid) = self.pid.filter(|&p| p > 0 && p <= i32::MAX as u32) {
                // SAFETY: pid is a live child process owned by this PTY session.
                unsafe {
                    libc::kill(-(pid as libc::pid_t), sig);
                }
            }
        }
        #[cfg(not(unix))]
        {
            if sig_name == "SIGWINCH" {
                // ConPTY repaint nudge: resize rows-1 -> rows without disturbing emulator state.
                let (cols, rows) = self.size();
                if rows > 1 {
                    if let Ok(master_guard) = self.master.lock() {
                        if let Some(master) = master_guard.as_ref() {
                            let _ = master.resize(PtySize {
                                rows: rows - 1,
                                cols,
                                pixel_width: 0,
                                pixel_height: 0,
                            });
                            let _ = master.resize(PtySize {
                                rows,
                                cols,
                                pixel_width: 0,
                                pixel_height: 0,
                            });
                        }
                    }
                }
            }
        }
    }

    pub fn set_paused(&self, paused: bool) {
        let (lock, cv) = &self.pause_gate;
        if let Ok(mut guard) = lock.lock() {
            guard.paused = paused;
            if !paused {
                cv.notify_all();
            }
        }
        #[cfg(unix)]
        if let Some(ref wakeup) = self.wakeup {
            wakeup.wake();
        }
    }

    /// Updates background state and invokes `emit` under the per-session lock so markers
    /// are always broadcast in the exact order of state transitions.
    pub fn set_background_and_emit<F: FnOnce(bool)>(&self, bg: bool, emit: F) {
        if let Ok(mut cur) = self.background_gate.lock() {
            if *cur != bg {
                *cur = bg;
                emit(bg);
            }
        }
    }

    pub fn apply_launch_note_change(&self, change: &Value) {
        let Ok(mut guard) = self.launch_note.lock() else {
            return;
        };
        if let Some(arm) = change.get("arm") {
            *guard = if arm.is_null() { None } else { Some(arm.clone()) };
        } else if let Some(retire_token) = change.get("retire").and_then(Value::as_str) {
            let matches = guard
                .as_ref()
                .and_then(|n| n.get("token"))
                .and_then(Value::as_str)
                .is_some_and(|t| t == retire_token);
            if matches {
                *guard = None;
            }
        }
    }

    pub fn launch_note(&self) -> Option<Value> {
        self.launch_note.lock().ok().and_then(|g| g.clone())
    }

    pub fn report_focus_lost(&self) {
        let wants_focus = self
            .output
            .lock()
            .ok()
            .is_some_and(|o| o.emulator.focus_reporting_enabled());
        if wants_focus {
            let _ = self.write_raw(b"\x1b[O");
        }
    }

    pub fn close_startup_query_authority(&self) -> u64 {
        self.startup_query_authority.store(false, Ordering::Release);
        self.output.lock().map(|o| o.output_seq).unwrap_or(0)
    }

    pub fn foreground_process_name(&self) -> Option<String> {
        if !self.is_alive() {
            return None;
        }
        #[cfg(unix)]
        {
            let pgrp = self
                .master
                .lock()
                .ok()
                .and_then(|m| m.as_ref().and_then(|inner| process_inspect::foreground_pgrp(inner.as_raw_fd())));
            process_inspect::foreground_process_name_from_pgrp(pgrp, self.pid)
        }
        #[cfg(not(unix))]
        {
            process_inspect::foreground_process_name(self.pid)
        }
    }

    #[cfg(unix)]
    pub fn observe_unix_process<F: FnOnce() -> u64>(
        &self,
        alloc_epoch: F,
    ) -> Option<UnixProcessObservation> {
        if !self.is_alive() {
            return None;
        }
        // Allocate the epoch under the master lock alongside tcgetpgrp so overlapping
        // inspections on the same PTY cannot assign a higher epoch to an older observation.
        let (observation_epoch, tty, foreground_pgrp) = match self.master.lock() {
            Ok(m) => {
                let fd = m.as_ref().and_then(PtyMasterHandle::as_raw_fd);
                let tty = process_inspect::tty_name(fd);
                let pgrp = process_inspect::foreground_pgrp(fd);
                let epoch = alloc_epoch();
                (epoch, tty, pgrp)
            }
            Err(_) => (alloc_epoch(), None, None),
        };
        let live_shell_start = self.pid.and_then(process_inspect::process_start_identity);
        // Reject a recycled PID if the live start identity no longer matches the spawned shell.
        let shell_start_identity = match (live_shell_start, self.pid_start_identity) {
            (Some(live), Some(expected)) if live != expected => None,
            (live, _) => live,
        };
        let foreground_process =
            process_inspect::foreground_process_name_from_pgrp(foreground_pgrp, self.pid);
        let foreground_process_start_identity = foreground_pgrp
            .filter(|&pgrp| pgrp > 0)
            .and_then(|pgrp| {
                let pgrp_u32 = pgrp as u32;
                if self.pid == Some(pgrp_u32) {
                    shell_start_identity
                } else {
                    process_inspect::process_start_identity(pgrp_u32)
                }
            });
        let has_bg_children = self.pid.is_some_and(process_inspect::has_child_processes);
        Some(UnixProcessObservation {
            observation_epoch,
            shell_pid: self.pid,
            shell_start_identity,
            tty,
            foreground_pgrp,
            foreground_process,
            foreground_process_start_identity,
            has_bg_children,
        })
    }

    pub fn has_child_processes(&self) -> bool {
        if !self.is_alive() {
            return false;
        }
        self.pid.is_some_and(process_inspect::has_child_processes)
    }

    pub fn clear_scrollback(&self) {
        if let Ok(mut out) = self.output.lock() {
            out.emulator.clear_scrollback();
            out.push_clear();
        }
    }

    pub fn reset_input_modes(&self) {
        if let Ok(mut out) = self.output.lock() {
            let reset = out.emulator.reset_input_modes();
            out.push_output(reset);
        }
    }

    pub fn size(&self) -> (u16, u16) {
        self.output
            .lock()
            .map(|o| (o.emulator.cols(), o.emulator.rows()))
            .unwrap_or((80, 24))
    }

    pub fn cwd(&self) -> Option<String> {
        self.output.lock().ok().and_then(|o| o.emulator.cwd())
    }

    pub fn get_snapshot(&self, scrollback_rows: Option<usize>) -> TerminalSnapshot {
        self.output
            .lock()
            .map(|mut o| {
                o.emulator.scroll_to_bottom();
                let seq = o.output_seq;
                o.emulator.get_snapshot(seq, scrollback_rows)
            })
            .unwrap_or_else(|_| HeadlessEmulator::new(80, 24, None).get_snapshot(0, scrollback_rows))
    }

    pub fn get_visible_projection_snapshot(&self) -> TerminalVisibleProjectionSnapshot {
        self.output
            .lock()
            .map(|mut o| {
                o.emulator.scroll_to_bottom();
                let seq = o.output_seq;
                o.emulator.get_visible_projection_snapshot(seq)
            })
            .unwrap_or_else(|_| {
                HeadlessEmulator::new(80, 24, None).get_visible_projection_snapshot(0)
            })
    }

    pub fn take_pending_output(&self, include_snapshot: bool) -> TakePendingOutputResult {
        let Ok(mut out) = self.output.lock() else {
            return TakePendingOutputResult {
                records: Vec::new(),
                drained_records: None,
                seq: 0,
                overflowed: false,
                snapshot: None,
            };
        };
        let snapshot = if include_snapshot {
            out.emulator.scroll_to_bottom();
            let seq = out.output_seq;
            Some(out.emulator.get_snapshot(seq, None))
        } else {
            None
        };
        let drained = std::mem::take(&mut out.pending_records);
        out.pending_bytes = 0;
        let ov = out.pending_overflowed;
        out.pending_overflowed = false;
        if !drained.is_empty() || ov || include_snapshot {
            out.pending_seq = out.pending_seq.saturating_add(1);
        }
        let seq = out.pending_seq;
        if include_snapshot {
            TakePendingOutputResult {
                records: Vec::new(),
                drained_records: Some(drained),
                seq,
                overflowed: ov,
                snapshot,
            }
        } else {
            TakePendingOutputResult {
                records: drained,
                drained_records: None,
                seq,
                overflowed: ov,
                snapshot: None,
            }
        }
    }

    pub fn session_info(&self, agent_session_owners: Vec<Value>) -> SessionInfo {
        let (cols, rows) = self.size();
        let alive = self.is_alive();
        SessionInfo {
            foreground_process: self.foreground_process_name(),
            session_id: self.session_id.clone(),
            incarnation_id: self.incarnation_id.clone(),
            state: if alive { "running" } else { "exited" },
            shell_state: "ready",
            is_alive: alive,
            pane_key: self.pane_key.clone(),
            wsl_distro: self.wsl_distro.clone(),
            pid: self.pid,
            cwd: self.cwd(),
            cols,
            rows,
            created_at: self.created_at,
            agent_session_owners,
        }
    }

    pub fn create_or_attach_payload(&self, is_new: bool) -> Value {
        let mut obj = serde_json::Map::new();
        obj.insert("isNew".into(), Value::Bool(is_new));
        obj.insert(
            "snapshot".into(),
            if is_new {
                Value::Null
            } else {
                serde_json::to_value(self.get_snapshot(None)).unwrap_or(Value::Null)
            },
        );
        obj.insert(
            "pid".into(),
            self.pid.map(Value::from).unwrap_or(Value::Null),
        );
        obj.insert("shellState".into(), Value::String("ready".into()));
        if self.history_seeded {
            obj.insert("historySeeded".into(), Value::Bool(true));
        }
        if let Some(ref agent) = self.launch_agent {
            obj.insert("launchAgent".into(), Value::String(agent.clone()));
        }
        obj.insert("launchNote".into(), self.launch_note().unwrap_or(Value::Null));
        obj.insert(
            "wslDistro".into(),
            self.wsl_distro
                .as_ref()
                .map(|d| Value::String(d.clone()))
                .unwrap_or(Value::Null),
        );
        obj.insert(
            "incarnationId".into(),
            Value::String(self.incarnation_id.clone()),
        );
        obj.insert("cwdReadableByDaemon".into(), Value::Bool(true));
        Value::Object(obj)
    }
}

#[cfg(target_os = "macos")]
fn release_allocator_memory() {
    extern "C" {
        fn malloc_zone_pressure_relief(zone: *mut libc::c_void, goal: libc::size_t) -> libc::size_t;
    }
    // SAFETY: Passing NULL relieves pressure across all default macOS malloc zones.
    unsafe {
        let _ = malloc_zone_pressure_relief(std::ptr::null_mut(), 0);
    }
}

#[cfg(not(target_os = "macos"))]
fn release_allocator_memory() {}

fn filter_startup_queries(query_carry: &mut Vec<u8>, chunk: &[u8]) -> (Vec<u8>, bool, bool) {
    let scan_buf: Vec<u8>;
    let scan: &[u8] = if query_carry.is_empty() {
        chunk
    } else {
        scan_buf = [&query_carry[..], chunk].concat();
        &scan_buf
    };
    query_carry.clear();
    let mut out = Vec::with_capacity(scan.len());
    let mut answer_cpr = false;
    let mut answer_da1 = false;
    let mut i = 0;
    while i < scan.len() {
        let rest = &scan[i..];
        if rest.starts_with(b"\x1b[6n") {
            answer_cpr = true;
            i += 4;
            continue;
        }
        if rest.starts_with(b"\x1b[0c") {
            answer_da1 = true;
            i += 4;
            continue;
        }
        if rest.starts_with(b"\x1b[c") {
            answer_da1 = true;
            i += 3;
            continue;
        }
        // Hold a trailing partial prefix of `\x1b[6n`, `\x1b[c`, or `\x1b[0c` for the next chunk.
        if rest.len() <= 3
            && (b"\x1b[6n".starts_with(rest)
                || b"\x1b[0c".starts_with(rest)
                || b"\x1b[c".starts_with(rest))
        {
            query_carry.extend_from_slice(rest);
            break;
        }
        out.push(scan[i]);
        i += 1;
    }
    (out, answer_cpr, answer_da1)
}

fn decode_utf8_stream(carry: &mut Vec<u8>, chunk: &[u8]) -> String {
    let input: &[u8] = if carry.is_empty() {
        chunk
    } else {
        carry.extend_from_slice(chunk);
        carry.as_slice()
    };
    let mut out = String::with_capacity(input.len());
    let mut pos = 0usize;
    let mut remaining_carry: Vec<u8> = Vec::new();
    while pos < input.len() {
        match std::str::from_utf8(&input[pos..]) {
            Ok(valid) => {
                out.push_str(valid);
                pos = input.len();
            }
            Err(err) => {
                let valid_len = err.valid_up_to();
                if valid_len > 0 {
                    // SAFETY: from_utf8 guarantees input[pos..pos + valid_len] is valid UTF-8.
                    out.push_str(unsafe {
                        std::str::from_utf8_unchecked(&input[pos..pos + valid_len])
                    });
                    pos += valid_len;
                }
                match err.error_len() {
                    Some(invalid_len) => {
                        out.push('\u{FFFD}');
                        pos += invalid_len;
                    }
                    None => {
                        remaining_carry.extend_from_slice(&input[pos..]);
                        break;
                    }
                }
            }
        }
    }
    *carry = remaining_carry;
    out
}

fn parse_wsl_unc_path(path: &str) -> Option<(String, String)> {
    let lower = path.to_ascii_lowercase();
    let rest = if lower.starts_with(r"\\wsl.localhost\") {
        &path[r"\\wsl.localhost\".len()..]
    } else if lower.starts_with(r"\\wsl$\") {
        &path[r"\\wsl$\".len()..]
    } else {
        return None;
    };
    let mut parts = rest.splitn(2, ['\\', '/']);
    let distro = parts.next().unwrap_or("").trim();
    if distro.is_empty() {
        return None;
    }
    let tail = parts.next().unwrap_or("").replace('\\', "/");
    let linux_path = if tail.is_empty() {
        "/".to_string()
    } else if tail.starts_with('/') {
        tail
    } else {
        format!("/{tail}")
    };
    Some((distro.to_string(), linux_path))
}

fn is_wsl_shell_name(shell: Option<&str>) -> bool {
    let Some(s) = shell.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    let base = s.rsplit(['\\', '/']).next().unwrap_or(s).to_ascii_lowercase();
    matches!(base.as_str(), "wsl" | "wsl.exe")
}

fn resolve_wsl_distro(req: &CreateOrAttachPayload) -> Option<String> {
    if let Some(ref cwd) = req.cwd {
        if let Some((distro, _)) = parse_wsl_unc_path(cwd) {
            return Some(distro);
        }
    }
    if is_wsl_shell_name(req.shell_override.as_deref()) {
        if let Some(ref explicit) = req.terminal_windows_wsl_distro {
            let trimmed = explicit.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

#[cfg_attr(unix, allow(dead_code))]
fn resolve_windows_shell_command_args(
    shell: &str,
    command: Option<&str>,
    extra_args: Option<&[String]>,
    wsl_distro: Option<&str>,
    cwd: Option<&str>,
    ps_impl: Option<&str>,
    find_pwsh: &dyn Fn() -> Option<String>,
) -> (String, Vec<String>) {
    if let Some(distro) = wsl_distro {
        let mut args = vec!["-d".to_string(), distro.to_string()];
        if let Some(dir) = cwd.filter(|c| !c.is_empty()) {
            let target_dir = parse_wsl_unc_path(dir)
                .map(|(_, linux_path)| linux_path)
                .unwrap_or_else(|| dir.to_string());
            args.push("--cd".to_string());
            args.push(target_dir);
        }
        if let Some(cmd) = command.filter(|c| !c.is_empty()) {
            args.push("--exec".to_string());
            args.push("sh".to_string());
            args.push("-lc".to_string());
            args.push(cmd.to_string());
        } else if let Some(extra) = extra_args {
            args.extend(extra.iter().cloned());
        }
        return ("wsl.exe".to_string(), args);
    }

    let mut chosen = shell.to_string();
    if is_powershell_family(&chosen) {
        let is_pwsh = shell_base_name(&chosen).starts_with("pwsh");
        // A path of the requested family is the exe main already resolved; keep it.
        let bare = !chosen.contains(['\\', '/']);
        match ps_impl.map(str::to_ascii_lowercase).as_deref() {
            Some("pwsh" | "pwsh.exe") if bare || !is_pwsh => chosen = "pwsh.exe".to_string(),
            Some("powershell" | "powershell.exe" | "windows-powershell") if bare || is_pwsh => {
                chosen = "powershell.exe".to_string()
            }
            Some("auto") if bare => {
                if let Some(pwsh) = find_pwsh() {
                    chosen = pwsh;
                }
            }
            _ => {}
        }
        // A bare pwsh goes through PATH, where the Store alias stub may sit; spawn the found exe or
        // inbox PowerShell, as Node does when 7+ is missing.
        if shell_base_name(&chosen).starts_with("pwsh") && !chosen.contains(['\\', '/']) {
            match find_pwsh() {
                Some(pwsh) => chosen = pwsh,
                // Args configured for pwsh may be pwsh-only; same rule as the spawn retry.
                None => return ("powershell.exe".to_string(), powershell_fallback_args(command)),
            }
        }
    }

    let final_base = shell_base_name(&chosen);
    // Typed in by PtySession::spawn; user shell args are dropped as for any startup command. `/d` keeps
    // AutoRun out as the `/d /c` path does, and `/k` hides the banner.
    if command.is_some_and(|c| is_typed_cmd_startup_command(&chosen, c)) {
        return (chosen, vec!["/d".into(), "/k".into(), CMD_UTF8_SETUP.into()]);
    }
    let is_cmd = matches!(final_base.as_str(), "cmd.exe" | "cmd");
    let is_powershell = matches!(
        final_base.as_str(),
        "powershell.exe" | "powershell" | "pwsh.exe" | "pwsh"
    );
    let posix_utf8 = posix_shell_takes_console_utf8_setup(&chosen);
    if let Some(cmd) = command.filter(|c| !c.is_empty()) {
        let args = if is_powershell {
            vec![
                "-NoLogo".into(),
                "-Command".into(),
                format!("{POWERSHELL_UTF8_SETUP}; {cmd}"),
            ]
        } else if matches!(
            final_base.as_str(),
            "bash.exe" | "bash" | "sh.exe" | "sh" | "zsh.exe" | "zsh"
        ) {
            let cmd = if posix_utf8 {
                format!("{POSIX_UTF8_SETUP}; {cmd}")
            } else {
                cmd.to_string()
            };
            vec!["-c".into(), cmd]
        } else if is_cmd {
            vec!["/d".into(), "/c".into(), format!("{CMD_UTF8_SETUP} & {cmd}")]
        } else {
            vec!["/d".into(), "/c".into(), cmd.to_string()]
        };
        return (chosen, args);
    }

    let args = match extra_args {
        Some(extra) if !extra.is_empty() => extra.to_vec(),
        _ if is_powershell => vec![
            "-NoLogo".into(),
            "-NoExit".into(),
            "-Command".into(),
            POWERSHELL_UTF8_SETUP.into(),
        ],
        _ if is_cmd => vec!["/k".into(), CMD_UTF8_SETUP.into()],
        _ if posix_utf8 => vec!["-c".into(), format!("{POSIX_UTF8_SETUP}; exec \"$BASH\" -i")],
        _ => Vec::new(),
    };
    (chosen, args)
}

// Windows consoles start in the OEM code page; Node's launch plan switches every pane to UTF-8 so
// programs that write UTF-8 bytes (not WriteConsoleW) render. See shell-args.ts and the OSC 133 bootstrap.
const CMD_UTF8_SETUP: &str = "chcp 65001 > nul";
const POSIX_UTF8_SETUP: &str = "chcp.com 65001 >/dev/null 2>&1";
const POWERSHELL_UTF8_SETUP: &str =
    "try { [Console]::OutputEncoding = [Console]::InputEncoding = $OutputEncoding = [Text.UTF8Encoding]::new() } catch {}";

/// Git Bash and other MSYS bash builds run `chcp.com` against the pane's console; WSL's System32
/// `bash.exe` and bare names resolved through PATH are left as they are.
fn posix_shell_takes_console_utf8_setup(shell: &str) -> bool {
    let lower = shell.to_ascii_lowercase().replace('/', "\\");
    shell_base_name(shell) == "bash.exe"
        && lower.contains('\\')
        && !["system32", "sysnative", "syswow64"]
            .iter()
            .any(|dir| lower.contains(&format!("\\{dir}\\")))
}

/// Args for inbox PowerShell standing in for a missing or failed pwsh: Orca's own startup args, without the user's custom shell
/// args, which may be pwsh-only (e.g. `-WorkingDirectory`) and make 5.1 exit at once.
fn powershell_fallback_args(command: Option<&str>) -> Vec<String> {
    resolve_windows_shell_command_args(
        "powershell.exe",
        command,
        None,
        None,
        None,
        None,
        &|| None,
    )
    .1
}

/// cmd.exe's input line limit; a longer typed line would be truncated silently.
const CMD_INPUT_MAX_UTF16_UNITS: usize = 8191;

/// A startup command that must be typed into cmd.exe rather than passed to it: portable-pty escapes
/// `"` as `\"` on the CreateProcessW command line, which cmd.exe reads literally. Control bytes stay on
/// argv: each CR/LF would submit a separate cmd line, so prompt text could run as commands.
fn is_typed_cmd_startup_command(shell: &str, command: &str) -> bool {
    command.contains('"')
        && !command.chars().any(|c| c.is_ascii_control())
        && command.encode_utf16().count() < CMD_INPUT_MAX_UTF16_UNITS
        && matches!(shell_base_name(shell).as_str(), "cmd" | "cmd.exe")
}

/// Returns the program, its args, and whether a missing Unix shell was replaced by a fallback.
fn resolve_shell(
    req: &CreateOrAttachPayload,
    wsl_distro: Option<&str>,
) -> (String, Vec<String>, bool) {
    #[cfg(windows)]
    {
        let terminal_path = req.env.as_ref().and_then(|env| {
            env.iter()
                .find(|(key, _)| key.eq_ignore_ascii_case("PATH"))
                .map(|(_, value)| value.clone())
        });
        let default_shell = req
            .shell_override
            .clone()
            .filter(|s| !s.is_empty())
            .or_else(|| {
                req.terminal_windows_power_shell_implementation
                    .as_deref()
                    .and_then(|p| match p.to_ascii_lowercase().as_str() {
                        "pwsh" | "pwsh.exe" => Some("pwsh.exe".to_string()),
                        "powershell" | "powershell.exe" | "windows-powershell" => {
                            Some("powershell.exe".to_string())
                        }
                        _ => None,
                    })
            })
            .or_else(|| std::env::var("ORCA_TERMINAL_WINDOWS_SHELL").ok())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "powershell.exe".to_string());
        let (shell, args) = resolve_windows_shell_command_args(
            &default_shell,
            req.command.as_deref(),
            req.terminal_shell_args.as_deref(),
            wsl_distro,
            req.cwd.as_deref(),
            req.terminal_windows_power_shell_implementation.as_deref(),
            &|| windows_pwsh::find_installed_pwsh(terminal_path.as_deref()),
        );
        (shell, args, false)
    }
    #[cfg(unix)]
    {
        let _ = wsl_distro;
        let requested = req
            .shell_override
            .clone()
            .filter(|s| !s.is_empty())
            .or_else(|| std::env::var("SHELL").ok())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "/bin/sh".to_string());
        let sh = resolve_unix_shell_path(&requested);
        let fell_back = sh != requested;
        let args = match req.command.as_deref().filter(|c| !c.is_empty()) {
            Some(command) => vec!["-c".into(), command.to_string()],
            // Configured args target the missing shell and could make the fallback exit.
            None if fell_back => Vec::new(),
            None => req.terminal_shell_args.clone().unwrap_or_default(),
        };
        (sh, args, fell_back)
    }
}

/// Node's resolveUnixShellPath selection; keeps the input when no fallback is runnable.
#[cfg(unix)]
fn resolve_unix_shell_path(shell: &str) -> String {
    let runnable = |path: &str| {
        let Ok(c_path) = std::ffi::CString::new(path) else {
            return false;
        };
        // SAFETY: c_path is a valid NUL-terminated C string that outlives the call.
        let executable = unsafe { libc::access(c_path.as_ptr(), libc::X_OK) } == 0;
        executable && std::fs::metadata(path).is_ok_and(|m| m.is_file())
    };
    if !std::path::Path::new(shell).is_absolute() || runnable(shell) {
        return shell.to_string();
    }
    ["/bin/zsh", "/bin/bash", "/bin/sh"]
        .into_iter()
        .find(|candidate| runnable(candidate))
        .unwrap_or(shell)
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::{
        decode_utf8_stream, filter_startup_queries, is_typed_cmd_startup_command,
        powershell_fallback_args, resolve_windows_shell_command_args,
    };

    fn next_rand(state: &mut u64) -> u64 {
        *state ^= *state << 13;
        *state ^= *state >> 7;
        *state ^= *state << 17;
        *state
    }

    #[test]
    fn decode_utf8_stream_preserves_multibyte_chars_across_chunks() {
        let mut carry = Vec::new();
        let full = "hi 🐳 中文 ok".as_bytes();
        let mut out = String::new();
        for chunk in full.chunks(2) {
            out.push_str(&decode_utf8_stream(&mut carry, chunk));
        }
        assert!(carry.is_empty());
        assert_eq!(out, "hi 🐳 中文 ok");
    }

    #[test]
    fn fuzz_decode_utf8_stream_matches_lossy_across_2000_random_chunkings() {
        let palette: &[&[u8]] = &[
            b"a",
            b"Z",
            "é".as_bytes(),
            "中".as_bytes(),
            "🐳".as_bytes(),
            &[0xff],
            &[0xc3],
            &[0xe2, 0x82],
            &[0xf0, 0x9f, 0x90],
        ];
        let mut rng = 0x9e37_79b9_7f4a_7c15u64;
        for _ in 0..2000 {
            let len = (next_rand(&mut rng) % 24) as usize + 1;
            let mut full = Vec::new();
            for _ in 0..len {
                let piece = palette[(next_rand(&mut rng) as usize) % palette.len()];
                full.extend_from_slice(piece);
            }
            let expected = String::from_utf8_lossy(&full).into_owned();
            let mut carry = Vec::new();
            let mut actual = String::new();
            let mut pos = 0;
            while pos < full.len() {
                let step = ((next_rand(&mut rng) % 7) as usize + 1).min(full.len() - pos);
                actual.push_str(&decode_utf8_stream(&mut carry, &full[pos..pos + step]));
                pos += step;
            }
            if !carry.is_empty() {
                actual.push_str(&String::from_utf8_lossy(&carry));
            }
            assert_eq!(actual, expected, "mismatch on bytes {full:?}");
        }
    }

    #[test]
    fn fuzz_startup_query_scanner_answers_every_split_query_exactly_once() {
        let queries: &[(&[u8], bool, bool)] = &[
            (b"\x1b[6n", true, false),
            (b"\x1b[c", false, true),
            (b"\x1b[0c", false, true),
        ];
        let mut rng = 0x1234_5678_9abc_def0u64;
        for _ in 0..3000 {
            let (q, exp_cpr, exp_da1) = queries[(next_rand(&mut rng) as usize) % queries.len()];
            let mut stream = Vec::new();
            let pre = (next_rand(&mut rng) % 5) as usize;
            let post = (next_rand(&mut rng) % 5) as usize;
            stream.extend(std::iter::repeat_n(b'x', pre));
            stream.extend_from_slice(q);
            stream.extend(std::iter::repeat_n(b'y', post));

            let mut carry = Vec::new();
            let mut filtered_out = Vec::new();
            let mut cpr_hits = 0usize;
            let mut da1_hits = 0usize;
            let mut pos = 0;
            while pos < stream.len() {
                let step = ((next_rand(&mut rng) % 4) as usize + 1).min(stream.len() - pos);
                let (filtered, cpr, da1) =
                    filter_startup_queries(&mut carry, &stream[pos..pos + step]);
                filtered_out.extend_from_slice(&filtered);
                if cpr {
                    cpr_hits += 1;
                }
                if da1 {
                    da1_hits += 1;
                }
                pos += step;
            }
            filtered_out.extend_from_slice(&carry);
            let mut expected = Vec::with_capacity(pre + post);
            expected.extend(std::iter::repeat_n(b'x', pre));
            expected.extend(std::iter::repeat_n(b'y', post));
            assert_eq!(cpr_hits, usize::from(exp_cpr), "CPR count mismatch for {stream:?}");
            assert_eq!(da1_hits, usize::from(exp_da1), "DA1 count mismatch for {stream:?}");
            assert_eq!(filtered_out, expected, "stripped bytes mismatch for {stream:?}");
        }
    }

    #[test]
    fn windows_powershell_auto_uses_found_pwsh_and_keeps_resolved_paths() {
        let pwsh = r"C:\Program Files\PowerShell\7\pwsh.exe";
        let inbox = r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe";
        let resolve = |shell: &str, ps_impl: &str, found: Option<&str>| {
            let found = found.map(str::to_string);
            resolve_windows_shell_command_args(
                shell,
                None,
                None,
                None,
                None,
                Some(ps_impl),
                &|| found.clone(),
            )
            .0
        };
        // STA-21938: Auto opened 5.1 even with pwsh installed.
        assert_eq!(resolve("powershell.exe", "auto", Some(pwsh)), pwsh);
        assert_eq!(resolve("powershell.exe", "auto", None), "powershell.exe");
        assert_eq!(resolve("powershell.exe", "pwsh.exe", Some(pwsh)), pwsh);
        assert_eq!(resolve("powershell.exe", "pwsh.exe", None), "powershell.exe");
        assert_eq!(resolve("pwsh.exe", "auto", None), "powershell.exe");
        // Main sends an absolute path with its settled implementation; neither is rewritten.
        assert_eq!(resolve(pwsh, "pwsh.exe", None), pwsh);
        assert_eq!(resolve(inbox, "powershell.exe", Some(pwsh)), inbox);
        assert_eq!(resolve(inbox, "auto", Some(pwsh)), inbox);
    }

    #[test]
    fn powershell_fallback_drops_user_shell_args_but_keeps_the_startup_command() {
        let user_args = vec!["-WorkingDirectory".to_string(), "~".to_string()];
        let pwsh = r"C:\Program Files\PowerShell\7\pwsh.exe";
        let (_, primary) = resolve_windows_shell_command_args(
            pwsh,
            None,
            Some(&user_args),
            None,
            None,
            None,
            &|| None,
        );
        assert_eq!(primary, user_args);
        let interactive_ps = vec!["-NoLogo", "-NoExit", "-Command", super::POWERSHELL_UTF8_SETUP];
        assert_eq!(powershell_fallback_args(None), interactive_ps);
        // Discovery finding no pwsh drops the configured args too; a found pwsh keeps them.
        let resolve = |found: Option<&str>| {
            let found = found.map(str::to_string);
            resolve_windows_shell_command_args(
                "powershell.exe",
                None,
                Some(&user_args),
                None,
                None,
                Some("pwsh.exe"),
                &|| found.clone(),
            )
        };
        assert_eq!(resolve(None).0, "powershell.exe");
        assert_eq!(resolve(None).1, interactive_ps);
        assert_eq!(resolve(Some(pwsh)), (pwsh.to_string(), user_args.clone()));
        assert_eq!(
            powershell_fallback_args(Some("claude")),
            vec![
                "-NoLogo".to_string(),
                "-Command".into(),
                format!("{}; claude", super::POWERSHELL_UTF8_SETUP)
            ]
        );
    }

    #[test]
    fn quoted_cmd_startup_command_is_typed_not_passed_on_the_command_line() {
        let user_args = vec!["/f".to_string()];
        let resolve = |command: Option<&str>| {
            resolve_windows_shell_command_args(
                "cmd.exe",
                command,
                Some(&user_args),
                None,
                None,
                None,
                &|| None,
            )
        };
        let quoted = r#"claude "--" "two words""#;
        let (shell, args) = resolve(Some(quoted));
        assert_eq!(shell, "cmd.exe");
        assert_eq!(args, vec!["/d", "/k", super::CMD_UTF8_SETUP]);
        assert!(is_typed_cmd_startup_command("cmd.exe", quoted));
        assert!(!is_typed_cmd_startup_command("cmd.exe", "echo two words"));
        assert!(!is_typed_cmd_startup_command("powershell.exe", quoted));
        for multi_line in ["claude \"a\nb\"", "claude \"a\"\r\n", "claude \"a\rdel x\""] {
            assert!(!is_typed_cmd_startup_command("cmd.exe", multi_line));
            let line = format!("{} & {multi_line}", super::CMD_UTF8_SETUP);
            assert_eq!(resolve(Some(multi_line)).1, vec!["/d", "/c", line.as_str()]);
        }
        for control in ["claude \"a\tb\"", "claude \"a\u{7f}\""] {
            assert!(!is_typed_cmd_startup_command("cmd.exe", control));
        }
        let at_limit = format!("\"{}\"", "\u{1F600}".repeat(4094));
        assert_eq!(at_limit.encode_utf16().count(), 8190);
        assert!(is_typed_cmd_startup_command("cmd.exe", &at_limit));
        let over_limit = format!("{at_limit}x");
        assert!(!is_typed_cmd_startup_command("cmd.exe", &over_limit));
    }

    #[test]
    fn windows_shell_args_respect_powershell_bash_cmd_and_wsl() {
        let (sh, args) = resolve_windows_shell_command_args(
            "powershell.exe",
            Some("echo hi"),
            None,
            None,
            None,
            Some("pwsh"),
            &|| Some(r"C:\Program Files\PowerShell\7\pwsh.exe".to_string()),
        );
        assert_eq!(sh, r"C:\Program Files\PowerShell\7\pwsh.exe");
        let line = format!("{}; echo hi", super::POWERSHELL_UTF8_SETUP);
        assert_eq!(args, vec!["-NoLogo", "-Command", line.as_str()]);

        let (sh, args) = resolve_windows_shell_command_args(
            r"C:\Program Files\Git\bin\bash.exe",
            Some("echo hi"),
            None,
            None,
            None,
            None,
            &|| None,
        );
        assert_eq!(sh, r"C:\Program Files\Git\bin\bash.exe");
        assert_eq!(args, vec!["-c", "chcp.com 65001 >/dev/null 2>&1; echo hi"]);

        let (sh, args) = resolve_windows_shell_command_args(
            "cmd.exe",
            Some("echo hi"),
            None,
            None,
            None,
            None,
            &|| None,
        );
        assert_eq!(sh, "cmd.exe");
        assert_eq!(args, vec!["/d", "/c", "chcp 65001 > nul & echo hi"]);

        let interactive = |shell: &str| {
            resolve_windows_shell_command_args(shell, None, None, None, None, None, &|| None).1
        };
        assert_eq!(interactive("cmd.exe"), vec!["/k", "chcp 65001 > nul"]);
        assert_eq!(
            interactive(r"C:\Program Files\Git\bin\bash.exe"),
            vec!["-c", "chcp.com 65001 >/dev/null 2>&1; exec \"$BASH\" -i"]
        );
        // WSL's launcher and PATH-resolved names are not Git Bash.
        assert!(interactive(r"C:\Windows\System32\bash.exe").is_empty());
        assert!(interactive("bash.exe").is_empty());

        let (sh, args) = resolve_windows_shell_command_args(
            "powershell.exe",
            Some("echo hi"),
            None,
            Some("Ubuntu"),
            Some(r"\\wsl.localhost\Ubuntu\home\user\repo"),
            None,
            &|| None,
        );
        assert_eq!(sh, "wsl.exe");
        assert_eq!(
            args,
            vec!["-d", "Ubuntu", "--cd", "/home/user/repo", "--exec", "sh", "-lc", "echo hi"]
        );

        // UNC path extraction (WSL experimental mode) + non-hijacking of native PowerShell.
        assert_eq!(
            super::parse_wsl_unc_path(r"\\wsl.localhost\Ubuntu\home\dev\repo"),
            Some(("Ubuntu".into(), "/home/dev/repo".into()))
        );
        assert_eq!(
            super::parse_wsl_unc_path(r"\\wsl$\Debian\srv\app"),
            Some(("Debian".into(), "/srv/app".into()))
        );
        assert!(super::is_wsl_shell_name(Some("wsl.exe")));
        assert!(!super::is_wsl_shell_name(Some("powershell.exe")));
    }

    #[cfg(unix)]
    #[test]
    fn unix_shell_falls_back_when_requested_absolute_shell_is_missing() {
        let payload =
            |shell: &str, command: Option<&str>| -> crate::protocol::CreateOrAttachPayload {
                serde_json::from_value(serde_json::json!({
                    "sessionId": "s",
                    "cols": 80,
                    "rows": 24,
                    "shellOverride": shell,
                    "terminalShellArgs": ["-l"],
                    "command": command,
                }))
                .unwrap()
            };
        let first_installed = ["/bin/zsh", "/bin/bash", "/bin/sh"]
            .into_iter()
            .find(|p| std::path::Path::new(p).exists())
            .unwrap();
        let missing = "/nonexistent/orca-missing-shell";

        let resolved = super::resolve_shell(&payload(missing, None), None);
        assert_eq!(resolved, (first_installed.to_string(), Vec::new(), true));

        let resolved = super::resolve_shell(&payload(missing, Some("echo hi")), None);
        assert_eq!(resolved.0, first_installed);
        assert_eq!(resolved.1, vec!["-c", "echo hi"]);

        let resolved = super::resolve_shell(&payload("/bin/sh", None), None);
        assert_eq!(
            resolved,
            ("/bin/sh".to_string(), vec!["-l".to_string()], false)
        );

        let resolved = super::resolve_shell(&payload("orca-missing-shell", None), None);
        assert_eq!(resolved.0, "orca-missing-shell");
        assert!(!resolved.2);
    }
}
