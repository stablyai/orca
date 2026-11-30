use crate::emulator::HeadlessEmulator;
use crate::process_inspect;
use crate::protocol::{
    CreateOrAttachPayload, PendingOutputRecord, SessionInfo, TakePendingOutputResult,
    TerminalSnapshot, TerminalVisibleProjectionSnapshot,
};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde_json::{json, Value};
use std::io::{Read, Write};
#[cfg(unix)]
use std::os::unix::io::RawFd;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

const MAX_PENDING_OUTPUT_BYTES: usize = 256 * 1024;
const PAUSE_FAILSAFE: Duration = Duration::from_secs(5);

pub type StreamSink = Arc<dyn Fn(StreamEvent) + Send + Sync>;

pub enum StreamEvent {
    Data {
        session_id: String,
        data: String,
        seq: u64,
        raw_length: usize,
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

struct PendingOutputState {
    records: Vec<PendingOutputRecord>,
    bytes: usize,
    seq: u64,
    overflowed: bool,
}

pub struct PtySession {
    pub session_id: String,
    pub incarnation_id: String,
    pub pid: Option<u32>,
    pub created_at: u64,
    pub launch_agent: Option<String>,
    pub pane_key: Option<String>,
    launch_note: Mutex<Option<Value>>,
    is_alive: AtomicBool,
    pause_gate: (Mutex<bool>, Condvar),
    background: AtomicBool,
    output_seq: AtomicU64,
    #[cfg(unix)]
    master_fd: Option<RawFd>,
    emulator: Mutex<HeadlessEmulator>,
    pending: Mutex<PendingOutputState>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
}

impl PtySession {
    pub fn spawn(
        req: &CreateOrAttachPayload,
        sink: StreamSink,
    ) -> Result<Arc<Self>, String> {
        let cols = req.cols.max(1);
        let rows = req.rows.max(1);
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|err| format!("openpty failed: {err}"))?;

        let (shell, shell_args) = resolve_shell(req);
        let mut cmd = CommandBuilder::new(&shell);
        for arg in &shell_args {
            cmd.arg(arg);
        }
        if let Some(ref cwd) = req.cwd {
            if !cwd.is_empty() {
                cmd.cwd(cwd);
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
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|err| format!("clone PTY reader failed: {err}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|err| format!("take PTY writer failed: {err}"))?;

        #[cfg(unix)]
        let master_fd = pair.master.as_raw_fd();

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
            launch_note: Mutex::new(None),
            is_alive: AtomicBool::new(true),
            pause_gate: (Mutex::new(false), Condvar::new()),
            background: AtomicBool::new(false),
            output_seq: AtomicU64::new(0),
            #[cfg(unix)]
            master_fd,
            emulator: Mutex::new(HeadlessEmulator::new(cols, rows, req.cwd.clone())),
            pending: Mutex::new(PendingOutputState {
                records: Vec::new(),
                bytes: 0,
                seq: 0,
                overflowed: false,
            }),
            master: Mutex::new(pair.master),
            writer: Mutex::new(writer),
            killer: Mutex::new(killer),
        });

        let session_ref = session.clone();
        let session_id = req.session_id.clone();
        thread::Builder::new()
            .name(format!("orca-pty-{session_id}"))
            .spawn(move || {
                let mut buf = [0u8; 16 * 1024];
                let mut utf8_carry: Vec<u8> = Vec::new();
                loop {
                    {
                        let (lock, cv) = &session_ref.pause_gate;
                        if let Ok(mut paused) = lock.lock() {
                            if *paused && session_ref.is_alive.load(Ordering::Acquire) {
                                let (guard, timeout) = cv
                                    .wait_timeout(paused, PAUSE_FAILSAFE)
                                    .unwrap_or_else(|e| e.into_inner());
                                paused = guard;
                                if timeout.timed_out() {
                                    // 5s failsafe prevents lost resumePty from freezing the PTY forever.
                                    *paused = false;
                                }
                            }
                        }
                    }
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let chunk = &buf[..n];
                            let replies = if let Ok(mut emu) = session_ref.emulator.lock() {
                                emu.feed(chunk)
                            } else {
                                Vec::new()
                            };
                            for reply in replies {
                                let _ = session_ref.write_raw(reply.as_bytes());
                            }
                            let text = decode_utf8_stream(&mut utf8_carry, chunk);
                            if text.is_empty() {
                                continue;
                            }
                            let utf16_len = text.encode_utf16().count() as u64;
                            let seq = session_ref
                                .output_seq
                                .fetch_add(utf16_len, Ordering::AcqRel)
                                + utf16_len;
                            if let Ok(mut p) = session_ref.pending.lock() {
                                if p.bytes + text.len() > MAX_PENDING_OUTPUT_BYTES {
                                    p.records.clear();
                                    p.bytes = 0;
                                    p.overflowed = true;
                                } else {
                                    p.bytes += text.len();
                                    p.records.push(PendingOutputRecord::Output {
                                        data: text.clone(),
                                    });
                                }
                            }
                            sink(StreamEvent::Data {
                                session_id: session_id.clone(),
                                data: text,
                                seq,
                                raw_length: n,
                            });
                        }
                    }
                }
                if !utf8_carry.is_empty() {
                    let tail = String::from_utf8_lossy(&utf8_carry).into_owned();
                    let utf16_len = tail.encode_utf16().count() as u64;
                    let seq = session_ref
                        .output_seq
                        .fetch_add(utf16_len, Ordering::AcqRel)
                        + utf16_len;
                    sink(StreamEvent::Data {
                        session_id: session_id.clone(),
                        data: tail,
                        seq,
                        raw_length: utf8_carry.len(),
                    });
                }
                let exit_code = child
                    .wait()
                    .map(|status| status.exit_code() as i32)
                    .unwrap_or(0);
                session_ref.is_alive.store(false, Ordering::Release);
                sink(StreamEvent::Exit {
                    session_id,
                    code: exit_code,
                    incarnation_id,
                });
            })
            .map_err(|err| format!("spawn PTY reader thread failed: {err}"))?;

        Ok(session)
    }

    pub fn is_alive(&self) -> bool {
        self.is_alive.load(Ordering::Acquire)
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
        let cols = cols.max(1);
        let rows = rows.max(1);
        if let Ok(master) = self.master.lock() {
            master
                .resize(PtySize {
                    rows,
                    cols,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .map_err(|err| format!("PTY resize failed: {err}"))?;
        }
        if let Ok(mut emu) = self.emulator.lock() {
            emu.resize(cols, rows);
        }
        if let Ok(mut p) = self.pending.lock() {
            p.records.push(PendingOutputRecord::Resize { cols, rows });
        }
        Ok(())
    }

    pub fn kill(&self) {
        self.is_alive.store(false, Ordering::Release);
        self.set_paused(false);
        if let Ok(mut killer) = self.killer.lock() {
            let _ = killer.kill();
        }
    }

    pub fn send_signal(&self, sig_name: &str) {
        #[cfg(unix)]
        if let Some(pid) = self.pid {
            let sig = match sig_name {
                "SIGWINCH" => libc::SIGWINCH,
                "SIGINT" => libc::SIGINT,
                "SIGTERM" => libc::SIGTERM,
                "SIGKILL" => libc::SIGKILL,
                "SIGHUP" => libc::SIGHUP,
                _ => return,
            };
            // SAFETY: pid is a live child process owned by this PTY session.
            unsafe {
                libc::kill(pid as libc::pid_t, sig);
            }
        }
        #[cfg(not(unix))]
        {
            let _ = sig_name;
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

    pub fn set_background(&self, bg: bool) -> bool {
        self.background.swap(bg, Ordering::AcqRel) != bg
    }

    pub fn foreground_process_name(&self) -> Option<String> {
        #[cfg(unix)]
        {
            process_inspect::foreground_process_name(self.master_fd, self.pid)
        }
        #[cfg(not(unix))]
        {
            process_inspect::foreground_process_name(self.pid)
        }
    }

    pub fn set_suppress_color_query_replies(&self, suppress: bool) {
        if let Ok(mut emu) = self.emulator.lock() {
            emu.set_suppress_color_query_replies(suppress);
        }
    }

    pub fn set_launch_note(&self, note: Option<Value>) {
        if let Ok(mut guard) = self.launch_note.lock() {
            *guard = note;
        }
    }

    pub fn launch_note(&self) -> Option<Value> {
        self.launch_note.lock().ok().and_then(|g| g.clone())
    }

    pub fn clear_scrollback(&self) {
        if let Ok(mut emu) = self.emulator.lock() {
            emu.clear_scrollback();
        }
        if let Ok(mut p) = self.pending.lock() {
            p.records.clear();
            p.bytes = 0;
            p.records.push(PendingOutputRecord::Clear);
        }
    }

    pub fn reset_input_modes(&self) {
        if let Ok(mut emu) = self.emulator.lock() {
            emu.reset_input_modes();
        }
    }

    pub fn size(&self) -> (u16, u16) {
        self.emulator
            .lock()
            .map(|e| (e.cols(), e.rows()))
            .unwrap_or((80, 24))
    }

    pub fn cwd(&self) -> Option<String> {
        self.emulator.lock().ok().and_then(|e| e.cwd())
    }

    pub fn get_snapshot(&self) -> TerminalSnapshot {
        let seq = self.output_seq.load(Ordering::Acquire);
        self.emulator
            .lock()
            .map(|mut e| {
                e.scroll_to_bottom();
                e.get_snapshot(seq)
            })
            .unwrap_or_else(|_| HeadlessEmulator::new(80, 24, None).get_snapshot(seq))
    }

    pub fn get_visible_projection_snapshot(&self) -> TerminalVisibleProjectionSnapshot {
        let seq = self.output_seq.load(Ordering::Acquire);
        self.emulator
            .lock()
            .map(|mut e| {
                e.scroll_to_bottom();
                e.get_visible_projection_snapshot(seq)
            })
            .unwrap_or_else(|_| {
                HeadlessEmulator::new(80, 24, None).get_visible_projection_snapshot(seq)
            })
    }

    pub fn take_pending_output(&self, include_snapshot: bool) -> TakePendingOutputResult {
        let snapshot = if include_snapshot {
            Some(self.get_snapshot())
        } else {
            None
        };
        let (records, seq, overflowed) = if let Ok(mut p) = self.pending.lock() {
            let drained = std::mem::take(&mut p.records);
            p.bytes = 0;
            let ov = p.overflowed;
            p.overflowed = false;
            if !drained.is_empty() || ov || include_snapshot {
                p.seq = p.seq.saturating_add(1);
            }
            (drained, p.seq, ov)
        } else {
            (Vec::new(), 0, false)
        };
        if include_snapshot {
            TakePendingOutputResult {
                records: Vec::new(),
                drained_records: Some(records),
                seq,
                overflowed,
                snapshot,
            }
        } else {
            TakePendingOutputResult {
                records,
                drained_records: None,
                seq,
                overflowed,
                snapshot: None,
            }
        }
    }

    pub fn session_info(&self) -> SessionInfo {
        let (cols, rows) = self.size();
        let alive = self.is_alive();
        SessionInfo {
            session_id: self.session_id.clone(),
            incarnation_id: self.incarnation_id.clone(),
            state: if alive { "running" } else { "exited" },
            shell_state: "ready",
            is_alive: alive,
            pane_key: self.pane_key.clone(),
            wsl_distro: None,
            pid: self.pid,
            cwd: self.cwd(),
            cols,
            rows,
            created_at: self.created_at,
        }
    }

    pub fn create_or_attach_payload(&self, is_new: bool) -> Value {
        json!({
            "isNew": is_new,
            "snapshot": if is_new { Value::Null } else { serde_json::to_value(self.get_snapshot()).unwrap_or(Value::Null) },
            "pid": self.pid,
            "shellState": "ready",
            "launchAgent": self.launch_agent,
            "launchNote": self.launch_note(),
            "wslDistro": Value::Null,
            "incarnationId": self.incarnation_id,
            "cwdReadableByDaemon": true
        })
    }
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

fn resolve_shell(req: &CreateOrAttachPayload) -> (String, Vec<String>) {
    if let Some(ref command) = req.command {
        if !command.is_empty() {
            #[cfg(unix)]
            {
                let sh = req
                    .shell_override
                    .clone()
                    .or_else(|| std::env::var("SHELL").ok())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "/bin/sh".to_string());
                return (sh, vec!["-c".into(), command.clone()]);
            }
            #[cfg(windows)]
            {
                return (
                    "cmd.exe".to_string(),
                    vec!["/d".into(), "/c".into(), command.clone()],
                );
            }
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
    #[cfg(unix)]
    {
        let sh = std::env::var("SHELL")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "/bin/sh".to_string());
        (sh, req.terminal_shell_args.clone().unwrap_or_default())
    }
    #[cfg(windows)]
    {
        let sh = std::env::var("COMSPEC")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "cmd.exe".to_string());
        (sh, req.terminal_shell_args.clone().unwrap_or_default())
    }
}

#[cfg(test)]
mod tests {
    use super::decode_utf8_stream;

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
}
