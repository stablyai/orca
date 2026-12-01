use crate::emulator::HeadlessEmulator;
use crate::process_inspect;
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
pub type ExitCallback = Arc<dyn Fn(&str, &str) + Send + Sync>;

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
            self.pending_bytes = 0;
            self.pending_overflowed = true;
            return;
        }
        self.pending_records.push(PendingOutputRecord::Clear);
    }
}

pub struct PtySession {
    pub session_id: String,
    pub incarnation_id: String,
    pub pid: Option<u32>,
    pub created_at: u64,
    pub launch_agent: Option<String>,
    pub pane_key: Option<String>,
    pub wsl_distro: Option<String>,
    pub history_seeded: bool,
    launch_note: Mutex<Option<Value>>,
    attached_clients: Mutex<HashSet<(String, u64)>>,
    is_alive: AtomicBool,
    startup_query_authority: AtomicBool,
    pause_gate: (Mutex<bool>, Condvar),
    background_gate: Mutex<bool>,
    output: Mutex<SessionOutputState>,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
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
        let (shell, shell_args) = resolve_shell(req, wsl_distro.as_deref());
        let mut cmd = CommandBuilder::new(&shell);
        for arg in &shell_args {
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
        let mut pane_key = None;
        if let Some(ref extra_env) = req.env {
            for (k, v) in extra_env {
                if k == "ORCA_PANE_KEY" {
                    pane_key = Some(v.clone());
                }
                cmd.env(k, v);
            }
        }

        let mut child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|err| format!("spawn PTY command failed: {err}"))?;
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
        let incarnation_id = Uuid::new_v4().to_string();
        let session = Arc::new(Self {
            session_id: req.session_id.clone(),
            incarnation_id: incarnation_id.clone(),
            pid,
            created_at: now_ms,
            launch_agent: req.launch_agent.clone(),
            pane_key,
            wsl_distro,
            history_seeded,
            launch_note: Mutex::new(None),
            attached_clients: Mutex::new(HashSet::new()),
            is_alive: AtomicBool::new(true),
            startup_query_authority: AtomicBool::new(cfg!(windows)),
            pause_gate: (Mutex::new(false), Condvar::new()),
            background_gate: Mutex::new(false),
            output: Mutex::new(SessionOutputState {
                emulator,
                output_seq: 0,
                pending_records: Vec::new(),
                pending_bytes: 0,
                pending_seq: 0,
                pending_overflowed: false,
            }),
            master: Mutex::new(Some(pair.master)),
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

        let session_ref = session.clone();
        let session_id = req.session_id.clone();
        let spawn_res = thread::Builder::new()
            .name(format!("orca-pty-{session_id}"))
            .spawn(move || {
                let mut buf = [0u8; 16 * 1024];
                let mut utf8_carry: Vec<u8> = Vec::new();
                let mut query_carry: Vec<u8> = Vec::new();
                loop {
                    {
                        let (lock, cv) = &session_ref.pause_gate;
                        if let Ok(mut paused) = lock.lock() {
                            if *paused && session_ref.is_alive.load(Ordering::Acquire) {
                                let deadline = Instant::now() + PAUSE_FAILSAFE;
                                while *paused && session_ref.is_alive.load(Ordering::Acquire) {
                                    let remaining = deadline.saturating_duration_since(Instant::now());
                                    if remaining.is_zero() {
                                        *paused = false;
                                        break;
                                    }
                                    let (guard, timeout) = cv
                                        .wait_timeout(paused, remaining)
                                        .unwrap_or_else(|e| e.into_inner());
                                    paused = guard;
                                    if timeout.timed_out() {
                                        *paused = false;
                                        break;
                                    }
                                }
                            }
                        }
                    }
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let chunk = &buf[..n];
                            if session_ref.startup_query_authority.load(Ordering::Acquire) {
                                // Answer ConPTY startup CPR/DA1 queries before a renderer attaches so
                                // Windows ConPTY does not stall waiting for cursor position reports.
                                // Carry a 3-byte overlap tail so 3-4 byte queries straddling reads still match.
                                let scan_buf: Vec<u8>;
                                let scan: &[u8] = if query_carry.is_empty() {
                                    chunk
                                } else {
                                    scan_buf = [&query_carry[..], chunk].concat();
                                    &scan_buf
                                };
                                let cpr_end = scan
                                    .windows(4)
                                    .rposition(|w| w == b"\x1b[6n")
                                    .map(|i| i + 4);
                                let da1_end = scan
                                    .windows(3)
                                    .rposition(|w| w == b"\x1b[c")
                                    .map(|i| i + 3)
                                    .max(
                                        scan.windows(4)
                                            .rposition(|w| w == b"\x1b[0c")
                                            .map(|i| i + 4),
                                    );
                                if cpr_end.is_some() {
                                    let _ = session_ref.write_raw(b"\x1b[1;1R");
                                }
                                if da1_end.is_some() {
                                    let _ = session_ref.write_raw(b"\x1b[?1;2c");
                                }
                                // Keep only the unmatched tail of scan (at most 3 bytes) so multi-byte
                                // split queries match and completed queries are never answered twice.
                                let consumed = cpr_end.unwrap_or(0).max(da1_end.unwrap_or(0));
                                let tail_start = consumed.max(scan.len().saturating_sub(3));
                                query_carry.clear();
                                query_carry.extend_from_slice(&scan[tail_start..]);
                            } else if !query_carry.is_empty() {
                                query_carry.clear();
                                query_carry.shrink_to_fit();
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
                #[cfg(unix)]
                let exit_code = child
                    .wait()
                    .map(|status| status.exit_code() as i32)
                    .unwrap_or(0);
                #[cfg(windows)]
                let exit_code = win_exit_code
                    .lock()
                    .ok()
                    .and_then(|g| *g)
                    .unwrap_or(0);
                session_ref.is_alive.store(false, Ordering::Release);
                on_exit(&session_id, &incarnation_id);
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

        Ok(session)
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
                master
                    .resize(PtySize {
                        rows,
                        cols,
                        pixel_width: 0,
                        pixel_height: 0,
                    })
                    .map_err(|err| format!("PTY resize failed: {err}"))?;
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
                // Signal the entire PTY process group so grandchildren don't hold the slave FD open.
                // SAFETY: -pid targets the session's process group while the child is still live.
                unsafe {
                    libc::kill(-(pid as libc::pid_t), libc::SIGHUP);
                    libc::kill(-(pid as libc::pid_t), libc::SIGTERM);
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
            *guard = paused;
            if !paused {
                cv.notify_all();
            }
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
            let master_fd = self
                .master
                .lock()
                .ok()
                .and_then(|m| m.as_ref().and_then(|inner| inner.as_raw_fd()));
            process_inspect::foreground_process_name(master_fd, self.pid)
        }
        #[cfg(not(unix))]
        {
            process_inspect::foreground_process_name(self.pid)
        }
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

    pub fn session_info(&self) -> SessionInfo {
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

fn resolve_wsl_distro(req: &CreateOrAttachPayload) -> Option<String> {
    if let Some(ref explicit) = req.terminal_windows_wsl_distro {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    if let Some(ref cwd) = req.cwd {
        let lower = cwd.to_ascii_lowercase();
        let rest = if lower.starts_with(r"\\wsl.localhost\") {
            &cwd[r"\\wsl.localhost\".len()..]
        } else if lower.starts_with(r"\\wsl$\") {
            &cwd[r"\\wsl$\".len()..]
        } else {
            ""
        };
        if !rest.is_empty() {
            let distro = rest.split(['\\', '/']).next().unwrap_or("").trim();
            if !distro.is_empty() {
                return Some(distro.to_string());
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
    ps_impl: Option<&str>,
) -> (String, Vec<String>) {
    if let Some(distro) = wsl_distro {
        let mut args = vec!["-d".to_string(), distro.to_string()];
        if let Some(cmd) = command.filter(|c| !c.is_empty()) {
            args.push("--".to_string());
            args.push("sh".to_string());
            args.push("-lc".to_string());
            args.push(cmd.to_string());
        } else if let Some(extra) = extra_args {
            args.extend(extra.iter().cloned());
        }
        return ("wsl.exe".to_string(), args);
    }

    let mut chosen = shell.to_string();
    let base = chosen
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(&chosen)
        .to_ascii_lowercase();
    if matches!(base.as_str(), "powershell.exe" | "powershell" | "pwsh.exe" | "pwsh") {
        if let Some(impl_name) = ps_impl {
            match impl_name.to_ascii_lowercase().as_str() {
                "pwsh" | "pwsh.exe" => chosen = "pwsh.exe".to_string(),
                "powershell" | "powershell.exe" | "windows-powershell" => {
                    chosen = "powershell.exe".to_string()
                }
                _ => {}
            }
        }
    }

    let final_base = chosen
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(&chosen)
        .to_ascii_lowercase();
    if let Some(cmd) = command.filter(|c| !c.is_empty()) {
        let args = if matches!(
            final_base.as_str(),
            "powershell.exe" | "powershell" | "pwsh.exe" | "pwsh"
        ) {
            vec!["-NoLogo".into(), "-Command".into(), cmd.to_string()]
        } else if matches!(
            final_base.as_str(),
            "bash.exe" | "bash" | "sh.exe" | "sh" | "zsh.exe" | "zsh"
        ) {
            vec!["-c".into(), cmd.to_string()]
        } else {
            vec!["/d".into(), "/c".into(), cmd.to_string()]
        };
        return (chosen, args);
    }

    (chosen, extra_args.map(<[String]>::to_vec).unwrap_or_default())
}

fn resolve_shell(req: &CreateOrAttachPayload, wsl_distro: Option<&str>) -> (String, Vec<String>) {
    #[cfg(windows)]
    {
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
            .or_else(|| std::env::var("COMSPEC").ok())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "cmd.exe".to_string());
        return resolve_windows_shell_command_args(
            &default_shell,
            req.command.as_deref(),
            req.terminal_shell_args.as_deref(),
            wsl_distro,
            req.terminal_windows_power_shell_implementation.as_deref(),
        );
    }
    #[cfg(unix)]
    {
        let _ = wsl_distro;
        if let Some(ref command) = req.command {
            if !command.is_empty() {
                let sh = req
                    .shell_override
                    .clone()
                    .or_else(|| std::env::var("SHELL").ok())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "/bin/sh".to_string());
                return (sh, vec!["-c".into(), command.clone()]);
            }
        }
        if let Some(ref override_shell) = req.shell_override {
            if !override_shell.is_empty() {
                return (
                    override_shell.clone(),
                    req.terminal_shell_args.clone().unwrap_or_default(),
                );
            }
        }
        let sh = std::env::var("SHELL")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "/bin/sh".to_string());
        (sh, req.terminal_shell_args.clone().unwrap_or_default())
    }
}

#[cfg(test)]
mod tests {
    use super::{decode_utf8_stream, resolve_windows_shell_command_args};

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
    fn windows_shell_args_respect_powershell_bash_cmd_and_wsl() {
        let (sh, args) = resolve_windows_shell_command_args(
            "powershell.exe",
            Some("echo hi"),
            None,
            None,
            Some("pwsh"),
        );
        assert_eq!(sh, "pwsh.exe");
        assert_eq!(args, vec!["-NoLogo", "-Command", "echo hi"]);

        let (sh, args) = resolve_windows_shell_command_args(
            r"C:\Program Files\Git\bin\bash.exe",
            Some("echo hi"),
            None,
            None,
            None,
        );
        assert_eq!(sh, r"C:\Program Files\Git\bin\bash.exe");
        assert_eq!(args, vec!["-c", "echo hi"]);

        let (sh, args) =
            resolve_windows_shell_command_args("cmd.exe", Some("echo hi"), None, None, None);
        assert_eq!(sh, "cmd.exe");
        assert_eq!(args, vec!["/d", "/c", "echo hi"]);

        let (sh, args) = resolve_windows_shell_command_args(
            "powershell.exe",
            Some("echo hi"),
            None,
            Some("Ubuntu"),
            None,
        );
        assert_eq!(sh, "wsl.exe");
        assert_eq!(args, vec!["-d", "Ubuntu", "--", "sh", "-lc", "echo hi"]);
    }
}
