use crate::pty_session::{HostEvent, SessionSummary};
use crate::wire;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::io::{self, BufWriter, Read, Stdout, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_RECONNECT_BUFFER_BYTES: usize = 4 * 1024 * 1024;
pub const REPLAY_RING_BUFFER_BYTES: usize = 512 * 1024;
const UNACKED_EXIT_ORPHAN_TTL: Duration = Duration::from_secs(300);
const WRITER_BUF_BYTES: usize = 64 * 1024 + 64;

struct ReplayRingBuffer {
    buf: Vec<u8>,
    write_pos: usize,
    full: bool,
    cap: usize,
    truncated: bool,
}

impl Default for ReplayRingBuffer {
    fn default() -> Self {
        Self::with_capacity(REPLAY_RING_BUFFER_BYTES)
    }
}

impl ReplayRingBuffer {
    fn with_capacity(cap: usize) -> Self {
        Self {
            buf: Vec::new(),
            write_pos: 0,
            full: false,
            cap,
            truncated: false,
        }
    }

    fn push(&mut self, bytes: &[u8]) {
        if bytes.is_empty() || self.cap == 0 {
            return;
        }
        if bytes.len() >= self.cap {
            let keep_from = bytes.len() - self.cap;
            if keep_from > 0 || !self.buf.is_empty() {
                self.truncated = true;
            }
            self.buf.clear();
            self.buf.reserve_exact(self.cap);
            self.buf.extend_from_slice(&bytes[keep_from..]);
            self.buf.shrink_to(self.cap);
            self.write_pos = 0;
            self.full = true;
            return;
        }
        if !self.full {
            let remaining = self.cap - self.buf.len();
            if bytes.len() <= remaining {
                let target_len = self.buf.len() + bytes.len();
                if target_len > self.buf.capacity()
                    && self.buf.capacity().saturating_mul(2) > self.cap
                {
                    self.buf.reserve_exact(self.cap - self.buf.len());
                }
                self.buf.extend_from_slice(bytes);
                if self.buf.len() == self.cap {
                    self.buf.shrink_to(self.cap);
                    self.full = true;
                    self.write_pos = 0;
                }
                return;
            }
            self.truncated = true;
            self.buf.reserve_exact(remaining);
            self.buf.extend_from_slice(&bytes[..remaining]);
            self.buf.shrink_to(self.cap);
            let overflow = &bytes[remaining..];
            self.buf[..overflow.len()].copy_from_slice(overflow);
            self.write_pos = overflow.len();
            self.full = true;
            return;
        }
        self.truncated = true;
        let first = (self.cap - self.write_pos).min(bytes.len());
        self.buf[self.write_pos..self.write_pos + first].copy_from_slice(&bytes[..first]);
        let second = bytes.len() - first;
        if second > 0 {
            self.buf[..second].copy_from_slice(&bytes[first..]);
            self.write_pos = second;
        } else {
            self.write_pos = (self.write_pos + first) % self.cap;
        }
    }

    fn snapshot(&self) -> Vec<u8> {
        if !self.full || self.write_pos == 0 {
            return self.buf.clone();
        }
        let mut out = Vec::with_capacity(self.cap);
        out.extend_from_slice(&self.buf[self.write_pos..]);
        out.extend_from_slice(&self.buf[..self.write_pos]);
        out
    }
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    if input.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let mut i = 0;
    while i + 3 <= input.len() {
        let n = ((input[i] as u32) << 16) | ((input[i + 1] as u32) << 8) | (input[i + 2] as u32);
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        out.push(TABLE[(n & 0x3f) as usize] as char);
        i += 3;
    }
    match &input[i..] {
        [a] => {
            let n = (*a as u32) << 16;
            out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
            out.push('=');
            out.push('=');
        }
        [a, b] => {
            let n = ((*a as u32) << 16) | ((*b as u32) << 8);
            out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
            out.push('=');
        }
        _ => {}
    }
    out
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExitedSessionSummary {
    pub pty_id: u32,
    pub exit_code: u32,
    pub signal: Option<u32>,
}

enum BufferedFrame {
    Data {
        seq: u64,
        fg_pgid: i32,
        bytes: Vec<u8>,
    },
    Event(HostEvent),
}

#[derive(Default)]
struct SessionReconnectBuffer {
    frames: VecDeque<BufferedFrame>,
    data_bytes: usize,
    dropped_bytes: u64,
    next_data_seq: u64,
}

impl SessionReconnectBuffer {
    fn push_data(&mut self, fg_pgid: i32, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        // Keep the newest bytes within the per-PTY cap without ever dropping Event frames.
        if bytes.len() >= MAX_RECONNECT_BUFFER_BYTES {
            let keep_from = bytes.len() - MAX_RECONNECT_BUFFER_BYTES;
            self.dropped_bytes = self
                .dropped_bytes
                .saturating_add(self.data_bytes as u64)
                .saturating_add(keep_from as u64);
            self.frames
                .retain(|f| matches!(f, BufferedFrame::Event(_)));
            self.data_bytes = bytes.len() - keep_from;
            let seq = self.next_data_seq;
            self.next_data_seq = self.next_data_seq.saturating_add(1);
            self.frames.push_back(BufferedFrame::Data {
                seq,
                fg_pgid,
                bytes: bytes[keep_from..].to_vec(),
            });
            return;
        }
        while self.data_bytes + bytes.len() > MAX_RECONNECT_BUFFER_BYTES {
            let Some(pos) = self
                .frames
                .iter()
                .position(|f| matches!(f, BufferedFrame::Data { .. }))
            else {
                break;
            };
            if let Some(BufferedFrame::Data { bytes: old, .. }) = self.frames.remove(pos) {
                self.data_bytes = self.data_bytes.saturating_sub(old.len());
                self.dropped_bytes = self.dropped_bytes.saturating_add(old.len() as u64);
            }
        }
        self.data_bytes += bytes.len();
        let seq = self.next_data_seq;
        self.next_data_seq = self.next_data_seq.saturating_add(1);
        self.frames.push_back(BufferedFrame::Data {
            seq,
            fg_pgid,
            bytes: bytes.to_vec(),
        });
    }

    fn push_event(&mut self, event: HostEvent) {
        self.frames.push_back(BufferedFrame::Event(event));
    }
}

struct ExitedUnackedEntry {
    summary: ExitedSessionSummary,
    exited_at: Instant,
}

struct ActiveController {
    epoch: u64,
    writer: BufWriter<Box<dyn Write + Send>>,
    cancel: Arc<dyn Fn() + Send + Sync>,
    buffering: bool,
}

enum HandoverWindow {
    Closed,
    LegacyPrepared,
    Fenced(String),
}

impl HandoverWindow {
    fn accepts(&self, id: Option<&str>) -> bool {
        match self {
            Self::Closed => false,
            Self::LegacyPrepared => id.is_none(),
            Self::Fenced(expected) => id == Some(expected.as_str()),
        }
    }
}

struct ServerHubState {
    controller_epoch: u64,
    handover: HandoverWindow,
    active: Option<ActiveController>,
    pending: HashMap<u32, SessionReconnectBuffer>,
    replay_buffers: HashMap<u32, ReplayRingBuffer>,
    retain_replay_buffers: bool,
    exited_unacked: HashMap<u32, ExitedUnackedEntry>,
    last_idle_since: Option<Instant>,
    shutting_down: bool,
    /// PTYs left by a controller whose stream broke without detach or handover, keyed by when.
    crash_orphans: HashMap<u32, Instant>,
    /// A controller a failed write evicted: its read loop's end is a crash too.
    broken_epoch: Option<u64>,
}

impl ServerHubState {
    /// Evicts the controller after a failed write; with no handover open, its PTYs become orphans.
    fn evict_broken_controller(&mut self) -> Option<Arc<dyn Fn() + Send + Sync>> {
        let old = self.active.take()?;
        if matches!(self.handover, HandoverWindow::Closed) {
            self.broken_epoch = Some(old.epoch);
        }
        Some(old.cancel)
    }

    fn record_crash_orphans(&mut self, pty_ids: impl IntoIterator<Item = u32>) {
        let now = Instant::now();
        for pty_id in pty_ids {
            self.crash_orphans.entry(pty_id).or_insert(now);
        }
    }
}

pub struct OutboundHub(HubInner);

enum HubInner {
    Stdio(Mutex<BufWriter<Stdout>>),
    Server {
        state: Box<Mutex<ServerHubState>>,
        data_writers: Mutex<()>,
        shutdown_flag: Arc<AtomicBool>,
        shutdown_cvar: Arc<(Mutex<bool>, Condvar)>,
        shutdown_wake: Arc<dyn Fn() + Send + Sync>,
    },
}

pub struct ControllerRegistration<'a> {
    pub claim_controller: bool,
    pub handover_id: Option<String>,
    pub start_buffered: bool,
    pub retain_replay_buffers: bool,
    pub writer: Box<dyn Write + Send>,
    pub cancel: Arc<dyn Fn() + Send + Sync>,
    pub sessions_snapshot: &'a [SessionSummary],
    pub next_pty_id: u32,
    pub hello_id: Option<u64>,
}

#[derive(Serialize)]
struct CommandReply<T: Serialize> {
    id: u64,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    payload: Option<T>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PrepareHandoverPayload<'a> {
    controller_epoch: u64,
    buffering: bool,
    handover_id: Option<&'a str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FlushAndResumePayload {
    controller_epoch: u64,
    resumed: bool,
    dropped_bytes_by_pty: HashMap<u32, u64>,
}

#[derive(Serialize)]
struct DetachPayload {
    detached: bool,
}

#[derive(Serialize)]
struct RetiringPayload {
    retiring: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReplayBufferPayload {
    pty_id: u32,
    data_base64: String,
    truncated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HelloPayload<'a> {
    protocol: &'static str,
    version: &'static str,
    pid: u32,
    controller_epoch: u64,
    next_pty_id: u32,
    sessions: &'a [SessionSummary],
    exited_sessions: &'a [ExitedSessionSummary],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PidRecord<'a> {
    pid: u32,
    protocol: &'static str,
    version: &'static str,
    endpoint: &'a str,
    binary_path: Option<String>,
    started_at_ms: u64,
}

fn build_command_reply<T: Serialize>(id: u64, result: Result<T, String>) -> CommandReply<T> {
    match result {
        Ok(payload) => CommandReply {
            id,
            ok: true,
            payload: Some(payload),
            error: None,
        },
        Err(error) => CommandReply {
            id,
            ok: false,
            payload: None,
            error: Some(error),
        },
    }
}

fn write_typed_reply_to<W: Write, T: Serialize>(
    writer: &mut W,
    id: Option<u64>,
    result: Result<T, String>,
) -> io::Result<()> {
    let Some(id) = id else {
        return Ok(());
    };
    wire::write_json_frame(writer, &build_command_reply(id, result))
}

fn write_typed_reply_buffered<W: Write, T: Serialize>(
    writer: &mut W,
    id: Option<u64>,
    result: Result<T, String>,
) -> io::Result<()> {
    let Some(id) = id else {
        return Ok(());
    };
    wire::write_json_frame_buffered(writer, &build_command_reply(id, result))
}

fn write_reply_to<W: Write>(
    writer: &mut W,
    id: Option<u64>,
    result: Result<serde_json::Value, String>,
) -> io::Result<()> {
    write_typed_reply_to(writer, id, result)
}

impl OutboundHub {
    pub fn new_stdio() -> Arc<Self> {
        Arc::new(Self(HubInner::Stdio(Mutex::new(BufWriter::with_capacity(
            WRITER_BUF_BYTES,
            io::stdout(),
        )))))
    }

    pub fn new_server(
        shutdown_flag: Arc<AtomicBool>,
        shutdown_cvar: Arc<(Mutex<bool>, Condvar)>,
        shutdown_wake: Arc<dyn Fn() + Send + Sync>,
    ) -> Arc<Self> {
        Arc::new(Self(HubInner::Server {
            data_writers: Mutex::new(()),
            state: Box::new(Mutex::new(ServerHubState {
                controller_epoch: 0,
                handover: HandoverWindow::Closed,
                active: None,
                pending: HashMap::new(),
                replay_buffers: HashMap::new(),
                retain_replay_buffers: true,
                exited_unacked: HashMap::new(),
                last_idle_since: None,
                shutting_down: false,
                crash_orphans: HashMap::new(),
                broken_epoch: None,
            })),
            shutdown_flag,
            shutdown_cvar,
            shutdown_wake,
        }))
    }

    pub fn is_server(&self) -> bool {
        matches!(self.0, HubInner::Server { .. })
    }

    pub fn is_active_epoch(&self, epoch: u64) -> bool {
        match &self.0 {
            HubInner::Stdio(_) => true,
            HubInner::Server { state, .. } => {
                let guard = state.lock().unwrap_or_else(|e| e.into_inner());
                guard.active.as_ref().is_some_and(|c| c.epoch == epoch)
            }
        }
    }

    pub fn emit_data(&self, pty_id: u32, fg_pgid: i32, bytes: &[u8]) {
        match &self.0 {
            HubInner::Stdio(out) => {
                let mut guard = out.lock().unwrap_or_else(|e| e.into_inner());
                let _ = wire::write_data_frame(&mut *guard, pty_id, fg_pgid, bytes);
            }
            HubInner::Server {
                state,
                data_writers,
                ..
            } => {
                // Only one PTY writer competes with controller commands for state at a time.
                let _writer = data_writers.lock().unwrap_or_else(|e| e.into_inner());
                let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
                if guard.retain_replay_buffers && !bytes.is_empty() {
                    guard.replay_buffers.entry(pty_id).or_default().push(bytes);
                }
                if let Some(ctrl) = guard.active.as_mut() {
                    if !ctrl.buffering {
                        if wire::write_data_frame(&mut ctrl.writer, pty_id, fg_pgid, bytes).is_ok()
                        {
                            return;
                        }
                        // Broken controller stream: preserve live PTYs and capture this chunk.
                        if let Some(cancel) = guard.evict_broken_controller() {
                            cancel();
                        }
                    }
                }
                guard
                    .pending
                    .entry(pty_id)
                    .or_default()
                    .push_data(fg_pgid, bytes);
            }
        }
    }

    pub fn emit_event(&self, event: HostEvent) {
        match &self.0 {
            HubInner::Stdio(out) => {
                let mut guard = out.lock().unwrap_or_else(|e| e.into_inner());
                let _ = wire::write_json_frame(&mut *guard, &event);
            }
            HubInner::Server { state, .. } => {
                let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(ctrl) = guard.active.as_mut() {
                    if !ctrl.buffering {
                        if wire::write_json_frame(&mut ctrl.writer, &event).is_ok() {
                            if let HostEvent::Exit { pty_id, .. } = &event {
                                guard.replay_buffers.remove(pty_id);
                            }
                            return;
                        }
                        if let Some(cancel) = guard.evict_broken_controller() {
                            cancel();
                        }
                    }
                }
                let pty_id = match &event {
                    HostEvent::Exit {
                        pty_id,
                        exit_code,
                        signal,
                    } => {
                        guard.exited_unacked.insert(
                            *pty_id,
                            ExitedUnackedEntry {
                                summary: ExitedSessionSummary {
                                    pty_id: *pty_id,
                                    exit_code: *exit_code,
                                    signal: *signal,
                                },
                                exited_at: Instant::now(),
                            },
                        );
                        *pty_id
                    }
                    HostEvent::InputClosed { pty_id, .. } => *pty_id,
                };
                guard.pending.entry(pty_id).or_default().push_event(event);
            }
        }
    }

    pub fn send_reply(
        &self,
        target_epoch: u64,
        id: Option<u64>,
        result: Result<serde_json::Value, String>,
    ) {
        match &self.0 {
            HubInner::Stdio(out) => {
                let mut guard = out.lock().unwrap_or_else(|e| e.into_inner());
                let _ = write_reply_to(&mut *guard, id, result);
            }
            HubInner::Server { state, .. } => {
                let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(ctrl) = guard.active.as_mut() {
                    if ctrl.epoch == target_epoch
                        && write_reply_to(&mut ctrl.writer, id, result).is_err()
                    {
                        if let Some(cancel) = guard.evict_broken_controller() {
                            cancel();
                        }
                    }
                }
            }
        }
    }

    pub fn prepare_handover(
        &self,
        target_epoch: u64,
        id: Option<u64>,
        handover_id: Option<String>,
    ) {
        if let HubInner::Server { state, .. } = &self.0 {
            let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(ctrl) = guard.active.as_mut() {
                if ctrl.epoch == target_epoch {
                    ctrl.buffering = true;
                    let payload = PrepareHandoverPayload {
                        controller_epoch: target_epoch,
                        buffering: true,
                        handover_id: handover_id.as_deref(),
                    };
                    if write_typed_reply_to(&mut ctrl.writer, id, Ok(payload)).is_err() {
                        if let Some(cancel) = guard.evict_broken_controller() {
                            cancel();
                        }
                    } else {
                        guard.handover = match handover_id {
                            Some(id) => HandoverWindow::Fenced(id),
                            None => HandoverWindow::LegacyPrepared,
                        };
                    }
                }
            }
        } else {
            self.send_reply(
                target_epoch,
                id,
                Err("prepareHandover requires detached server mode".to_string()),
            );
        }
    }

    pub fn flush_and_resume(&self, target_epoch: u64, id: Option<u64>) {
        if let HubInner::Server { state, .. } = &self.0 {
            let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
            if !guard
                .active
                .as_ref()
                .is_some_and(|c| c.epoch == target_epoch)
            {
                return;
            }
            // Abort and resume both end the claim window under the registration lock.
            guard.handover = HandoverWindow::Closed;
            let pending = std::mem::take(&mut guard.pending);
            let mut dropped_bytes_by_pty = HashMap::new();
            for (&pty_id, buf) in &pending {
                if buf.dropped_bytes > 0 {
                    dropped_bytes_by_pty.insert(pty_id, buf.dropped_bytes);
                }
            }
            let reply_payload = FlushAndResumePayload {
                controller_epoch: target_epoch,
                resumed: true,
                dropped_bytes_by_pty,
            };
            let Some(ctrl) = guard.active.as_mut() else {
                guard.pending = pending;
                return;
            };
            let mut write_failed =
                write_typed_reply_buffered(&mut ctrl.writer, id, Ok(reply_payload)).is_err();
            let mut delivered_exits = Vec::new();
            if !write_failed {
                'outer: for (&pty_id, buf) in &pending {
                    for frame in &buf.frames {
                        let res = match frame {
                            BufferedFrame::Data { fg_pgid, bytes, .. } => {
                                wire::write_data_frame_buffered(
                                    &mut ctrl.writer,
                                    pty_id,
                                    *fg_pgid,
                                    bytes,
                                )
                            }
                            BufferedFrame::Event(event) => {
                                wire::write_json_frame_buffered(&mut ctrl.writer, event)
                            }
                        };
                        if res.is_err() {
                            write_failed = true;
                            break 'outer;
                        }
                        if let BufferedFrame::Event(HostEvent::Exit { pty_id, .. }) = frame {
                            delivered_exits.push(*pty_id);
                        }
                    }
                }
            }
            if !write_failed && ctrl.writer.flush().is_err() {
                write_failed = true;
            }
            if write_failed {
                // Retain all pending frames and unacked exits until the batch flush reaches the transport.
                guard.pending = pending;
                if let Some(cancel) = guard.evict_broken_controller() {
                    cancel();
                }
            } else {
                ctrl.buffering = false;
                for pty_id in delivered_exits {
                    guard.exited_unacked.remove(&pty_id);
                    guard.replay_buffers.remove(&pty_id);
                }
            }
        } else {
            self.send_reply(target_epoch, id, Ok(serde_json::json!({ "resumed": true })));
        }
    }

    pub fn detach_controller(&self, target_epoch: u64, id: Option<u64>) {
        if let HubInner::Server { state, .. } = &self.0 {
            let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(ctrl) = guard.active.as_mut() {
                if ctrl.epoch == target_epoch {
                    let _ = write_typed_reply_to(
                        &mut ctrl.writer,
                        id,
                        Ok(DetachPayload { detached: true }),
                    );
                    let _ = ctrl.writer.flush();
                    guard.active = None;
                }
            }
        }
    }

    /// A stream that ends while still active broke without detach: the daemon died. Its live PTYs
    /// become crash orphans unless a handover window is carrying them.
    pub fn disconnect_epoch(&self, epoch: u64, live_pty_ids: Vec<u32>) {
        if let HubInner::Server { state, .. } = &self.0 {
            let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
            let crashed = if guard.active.as_ref().is_some_and(|c| c.epoch == epoch) {
                guard.active = None;
                true
            } else if guard.broken_epoch == Some(epoch) {
                guard.broken_epoch = None;
                true
            } else {
                false
            };
            if crashed && matches!(guard.handover, HandoverWindow::Closed) {
                guard.record_crash_orphans(live_pty_ids);
            }
        }
    }

    /// Crash orphans unclaimed for `ttl`; none while a handover window is open.
    pub fn due_crash_orphans(&self, ttl: Duration) -> Vec<u32> {
        let HubInner::Server { state, .. } = &self.0 else {
            return Vec::new();
        };
        let guard = state.lock().unwrap_or_else(|e| e.into_inner());
        if !matches!(guard.handover, HandoverWindow::Closed) {
            return Vec::new();
        }
        let now = Instant::now();
        guard
            .crash_orphans
            .iter()
            .filter(|(_, since)| now.duration_since(**since) >= ttl)
            .map(|(pty_id, _)| *pty_id)
            .collect()
    }

    /// Commits one reap under the lock: a claim or a handover opening since the scan keeps the PTY.
    pub fn commit_crash_orphan_reap(&self, pty_id: u32, ttl: Duration) -> bool {
        let HubInner::Server { state, .. } = &self.0 else {
            return false;
        };
        let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
        if !matches!(guard.handover, HandoverWindow::Closed)
            || !guard
                .crash_orphans
                .get(&pty_id)
                .is_some_and(|since| since.elapsed() >= ttl)
        {
            return false;
        }
        guard.crash_orphans.remove(&pty_id);
        true
    }

    pub fn get_replay_buffer(&self, target_epoch: u64, id: Option<u64>, pty_id: u32) {
        let HubInner::Server { state, .. } = &self.0 else {
            self.send_reply(
                target_epoch,
                id,
                Err("getReplayBuffer requires detached server mode".to_string()),
            );
            return;
        };
        let (snapshot, truncated, data_seq_watermark, dropped_at_snapshot) = {
            let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
            if !guard
                .active
                .as_ref()
                .is_some_and(|c| c.epoch == target_epoch)
            {
                return;
            }
            // Reading the replay is how a reconnecting daemon adopts a PTY (#63405).
            guard.crash_orphans.remove(&pty_id);
            let (bytes, truncated) = match guard.replay_buffers.get(&pty_id) {
                Some(buf) => (buf.snapshot(), buf.truncated),
                None => (Vec::new(), false),
            };
            let (watermark, dropped) = guard
                .pending
                .get(&pty_id)
                .map(|b| (b.next_data_seq, b.dropped_bytes))
                .unwrap_or((0, 0));
            (bytes, truncated, watermark, dropped)
        };
        let payload = ReplayBufferPayload {
            pty_id,
            data_base64: encode_base64(&snapshot),
            truncated,
        };
        let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
        let Some(ctrl) = guard.active.as_mut() else {
            return;
        };
        if ctrl.epoch != target_epoch {
            return;
        }
        if write_typed_reply_to(&mut ctrl.writer, id, Ok(payload)).is_err() {
            if let Some(cancel) = guard.evict_broken_controller() {
                cancel();
            }
            return;
        }
        if data_seq_watermark > 0 {
            if let Some(pending_buf) = guard.pending.get_mut(&pty_id) {
                pending_buf.frames.retain(|f| match f {
                    BufferedFrame::Data { seq, bytes, .. } if *seq < data_seq_watermark => {
                        pending_buf.data_bytes = pending_buf.data_bytes.saturating_sub(bytes.len());
                        false
                    }
                    _ => true,
                });
                pending_buf.dropped_bytes = pending_buf
                    .dropped_bytes
                    .saturating_sub(dropped_at_snapshot);
                if pending_buf.frames.is_empty() {
                    guard.pending.remove(&pty_id);
                }
            }
        }
    }

    pub fn clear_pending_for_pty(&self, pty_id: u32) {
        if let HubInner::Server { state, .. } = &self.0 {
            let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
            guard.pending.remove(&pty_id);
            guard.exited_unacked.remove(&pty_id);
            guard.replay_buffers.remove(&pty_id);
            guard.crash_orphans.remove(&pty_id);
        }
    }

    pub fn register_controller(&self, mut reg: ControllerRegistration<'_>) -> Result<u64, String> {
        let HubInner::Server { state, .. } = &self.0 else {
            return Err("not in server mode".to_string());
        };
        let mut evicted_cancel: Option<Arc<dyn Fn() + Send + Sync>> = None;
        let mut cleared_replays = false;
        let epoch = {
            let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
            if guard.shutting_down {
                let _ = write_reply_to(
                    &mut reg.writer,
                    reg.hello_id,
                    Err("host_shutting_down".to_string()),
                );
                return Err("host_shutting_down".to_string());
            }
            if guard.active.is_some() && !reg.claim_controller {
                let _ = write_reply_to(
                    &mut reg.writer,
                    reg.hello_id,
                    Err("controller_already_connected".to_string()),
                );
                return Err("controller_already_connected".to_string());
            }
            // Keep the id through a lost hello reply so the same importer can retry.
            if reg.claim_controller && !guard.handover.accepts(reg.handover_id.as_deref()) {
                let error = "handover_expired".to_string();
                let _ = write_reply_to(&mut reg.writer, reg.hello_id, Err(error.clone()));
                return Err(error);
            }
            let epoch = guard.controller_epoch + 1;
            let mut buf_writer = BufWriter::with_capacity(WRITER_BUF_BYTES, reg.writer);
            let exited: Vec<ExitedSessionSummary> = guard
                .exited_unacked
                .values()
                .map(|e| e.summary.clone())
                .collect();
            let payload = HelloPayload {
                protocol: crate::PROTOCOL_VERSION,
                version: env!("CARGO_PKG_VERSION"),
                pid: std::process::id(),
                controller_epoch: epoch,
                next_pty_id: reg.next_pty_id,
                sessions: reg.sessions_snapshot,
                exited_sessions: &exited,
            };
            if let Err(err) = write_typed_reply_to(&mut buf_writer, reg.hello_id, Ok(payload)) {
                return Err(format!("write hello reply failed: {err}"));
            }
            if !reg.claim_controller {
                guard.handover = HandoverWindow::Closed;
            }
            if let Some(old) = guard.active.take() {
                evicted_cancel = Some(old.cancel);
            }
            // The broken controller's read loop may end after this hello; record its PTYs now.
            if guard.broken_epoch.take().is_some()
                && matches!(guard.handover, HandoverWindow::Closed)
            {
                guard.record_crash_orphans(reg.sessions_snapshot.iter().map(|s| s.pty_id));
            }
            guard.controller_epoch = epoch;
            guard.last_idle_since = None;
            guard.retain_replay_buffers = reg.retain_replay_buffers;
            if !reg.retain_replay_buffers && !guard.replay_buffers.is_empty() {
                guard.replay_buffers.clear();
                guard.replay_buffers.shrink_to_fit();
                cleared_replays = true;
            }
            guard.active = Some(ActiveController {
                epoch,
                writer: buf_writer,
                cancel: reg.cancel,
                buffering: reg.start_buffered || reg.claim_controller,
            });
            epoch
        };
        if let Some(cancel_old) = evicted_cancel {
            cancel_old();
        }
        if cleared_replays {
            crate::pty_session::release_allocator_memory();
        }
        Ok(epoch)
    }

    pub fn try_begin_idle_shutdown(
        &self,
        sessions_empty: bool,
        in_flight_empty: bool,
        target_epoch: Option<u64>,
        reply_id: Option<u64>,
    ) -> bool {
        let HubInner::Server {
            state,
            shutdown_flag,
            shutdown_cvar,
            shutdown_wake,
            ..
        } = &self.0
        else {
            return false;
        };
        let should_stop = {
            let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
            let is_idle = sessions_empty && in_flight_empty && guard.exited_unacked.is_empty();
            if is_idle && target_epoch.is_some() {
                guard.shutting_down = true;
                if let (Some(epoch), Some(ctrl)) = (target_epoch, guard.active.as_mut()) {
                    if ctrl.epoch == epoch {
                        let _ = write_typed_reply_to(
                            &mut ctrl.writer,
                            reply_id,
                            Ok(RetiringPayload { retiring: true }),
                        );
                        let _ = ctrl.writer.flush();
                    }
                }
                true
            } else if target_epoch.is_some() {
                if let (Some(epoch), Some(ctrl)) = (target_epoch, guard.active.as_mut()) {
                    if ctrl.epoch == epoch {
                        let _ = write_typed_reply_to(
                            &mut ctrl.writer,
                            reply_id,
                            Ok(RetiringPayload { retiring: false }),
                        );
                    }
                }
                false
            } else {
                false
            }
        };
        if should_stop {
            shutdown_flag.store(true, Ordering::Release);
            let (lock, cvar) = &**shutdown_cvar;
            let mut flag = lock.lock().unwrap_or_else(|e| e.into_inner());
            *flag = true;
            cvar.notify_all();
            (shutdown_wake)();
        }
        should_stop
    }

    pub fn tick_idle_reaper(
        &self,
        sessions_empty: bool,
        in_flight_empty: bool,
        idle_timeout: Duration,
    ) -> bool {
        let HubInner::Server {
            state,
            shutdown_flag,
            shutdown_cvar,
            shutdown_wake,
            ..
        } = &self.0
        else {
            return false;
        };
        let should_stop = {
            let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
            if guard.shutting_down {
                return true;
            }
            if guard.active.is_some() {
                guard.last_idle_since = None;
                return false;
            }
            // Expire orphaned exited-session records after TTL when no controller is attached.
            let now = Instant::now();
            let mut expired_exits = Vec::new();
            guard.exited_unacked.retain(|pty_id, entry| {
                let keep = now.duration_since(entry.exited_at) < UNACKED_EXIT_ORPHAN_TTL;
                if !keep {
                    expired_exits.push(*pty_id);
                }
                keep
            });
            for pty_id in expired_exits {
                guard.pending.remove(&pty_id);
                guard.replay_buffers.remove(&pty_id);
            }
            if !sessions_empty || !in_flight_empty || !guard.exited_unacked.is_empty() {
                guard.last_idle_since = None;
                return false;
            }
            guard.pending.clear();
            guard.replay_buffers.clear();
            let since = *guard.last_idle_since.get_or_insert(now);
            if now.duration_since(since) >= idle_timeout {
                guard.shutting_down = true;
                true
            } else {
                false
            }
        };
        if should_stop {
            shutdown_flag.store(true, Ordering::Release);
            let (lock, cvar) = &**shutdown_cvar;
            let mut flag = lock.lock().unwrap_or_else(|e| e.into_inner());
            *flag = true;
            cvar.notify_all();
            (shutdown_wake)();
        }
        should_stop
    }

    pub fn trigger_shutdown(&self) {
        if let HubInner::Server {
            state,
            shutdown_flag,
            shutdown_cvar,
            shutdown_wake,
            ..
        } = &self.0
        {
            let evicted = {
                let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
                guard.shutting_down = true;
                guard.active.take().map(|c| c.cancel)
            };
            if let Some(cancel) = evicted {
                cancel();
            }
            shutdown_flag.store(true, Ordering::Release);
            let (lock, cvar) = &**shutdown_cvar;
            let mut flag = lock.lock().unwrap_or_else(|e| e.into_inner());
            *flag = true;
            cvar.notify_all();
            (shutdown_wake)();
        }
    }
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn read_token_file(path: &Path) -> Result<String, String> {
    let raw = std::fs::read_to_string(path)
        .map_err(|err| format!("read token file {}: {err}", path.display()))?;
    let token = raw.trim().to_string();
    if token.len() < 16 {
        return Err(format!(
            "token file {} must contain at least 16 bytes",
            path.display()
        ));
    }
    Ok(token)
}

pub fn write_pid_record(pid_file: &Path, endpoint: &str) -> Result<(), String> {
    let started_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let binary_path = std::env::current_exe()
        .ok()
        .and_then(|p| p.to_str().map(ToOwned::to_owned));
    let record = PidRecord {
        pid: std::process::id(),
        protocol: crate::PROTOCOL_VERSION,
        version: env!("CARGO_PKG_VERSION"),
        endpoint,
        binary_path,
        started_at_ms,
    };
    let payload = serde_json::to_string(&record).map_err(|err| format!("serialize pid: {err}"))?;
    let tmp_name = format!(
        "{}.tmp.{}",
        pid_file
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("pty-host.pid"),
        std::process::id()
    );
    let tmp_path = pid_file.with_file_name(tmp_name);
    std::fs::write(&tmp_path, payload.as_bytes())
        .map_err(|err| format!("write temp pid file {}: {err}", tmp_path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp_path, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp_path, pid_file)
        .map_err(|err| format!("rename pid file {}: {err}", pid_file.display()))
}

pub struct AcceptedConnection {
    pub reader: Box<dyn Read + Send>,
    pub writer: Box<dyn Write + Send>,
    pub cancel: Arc<dyn Fn() + Send + Sync>,
    pub set_read_timeout: Box<dyn Fn(Option<Duration>) + Send>,
}

#[cfg(unix)]
mod unix_listener;
#[cfg(unix)]
pub use unix_listener::PlatformListener;

#[cfg(windows)]
mod win_pipe;

#[cfg(windows)]
pub use win_pipe::PlatformListener;

#[cfg(test)]
mod tests {
    use super::*;

    struct FailingWriter;

    impl Write for FailingWriter {
        fn write(&mut self, _buf: &[u8]) -> io::Result<usize> {
            Err(io::Error::from(io::ErrorKind::BrokenPipe))
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    /// Accepts `ok_writes` writes, then fails like a dead peer.
    struct FailAfterWriter {
        ok_writes: usize,
    }

    impl Write for FailAfterWriter {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            if self.ok_writes == 0 {
                return Err(io::Error::from(io::ErrorKind::BrokenPipe));
            }
            self.ok_writes -= 1;
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    fn server_hub() -> Arc<OutboundHub> {
        OutboundHub::new_server(
            Arc::new(AtomicBool::new(false)),
            Arc::new((Mutex::new(false), Condvar::new())),
            Arc::new(|| {}),
        )
    }

    fn register(hub: &OutboundHub, writer: Box<dyn Write + Send>) -> u64 {
        register_with(hub, writer, &[])
    }

    fn register_with(
        hub: &OutboundHub,
        writer: Box<dyn Write + Send>,
        sessions_snapshot: &[SessionSummary],
    ) -> u64 {
        hub.register_controller(ControllerRegistration {
            claim_controller: false,
            handover_id: None,
            start_buffered: false,
            retain_replay_buffers: true,
            writer,
            cancel: Arc::new(|| {}),
            sessions_snapshot,
            next_pty_id: 1,
            hello_id: None,
        })
        .expect("register controller")
    }

    #[test]
    fn a_crash_with_a_handover_window_open_records_no_orphans() {
        let hub = server_hub();
        let epoch = register(&hub, Box::new(io::sink()));
        hub.prepare_handover(epoch, None, Some("h1".to_string()));
        hub.disconnect_epoch(epoch, vec![1]);
        assert_eq!(hub.due_crash_orphans(Duration::ZERO), Vec::<u32>::new());
    }

    #[test]
    fn a_failed_write_in_a_handover_window_records_no_orphans_even_after_a_plain_hello() {
        let hub = server_hub();
        // The prepareHandover reply goes through (the helper's hello sends none); the next fails.
        let epoch = register(&hub, Box::new(FailAfterWriter { ok_writes: 1 }));
        hub.prepare_handover(epoch, Some(1), Some("h1".to_string()));
        hub.send_reply(epoch, Some(2), Ok(serde_json::json!({ "pong": true })));
        assert!(!hub.is_active_epoch(epoch), "the failed reply must evict the controller");
        let summary = SessionSummary {
            pty_id: 1,
            pid: 4242,
            pts_name: None,
            cols: 80,
            rows: 24,
            is_alive: true,
            fg_pgid: 0,
            has_job: false,
            uses_system_conpty: false,
            meta: None,
        };
        register_with(&hub, Box::new(io::sink()), &[summary]);
        hub.disconnect_epoch(epoch, vec![1]);
        assert_eq!(hub.due_crash_orphans(Duration::ZERO), Vec::<u32>::new());
    }

    #[test]
    fn a_crash_found_by_a_failed_write_records_orphans() {
        let hub = server_hub();
        let epoch = register(&hub, Box::new(FailingWriter));
        hub.emit_data(1, 0, b"busy");
        hub.disconnect_epoch(epoch, vec![1]);
        assert_eq!(hub.due_crash_orphans(Duration::ZERO), vec![1]);
    }

    #[test]
    fn a_successor_hello_records_the_broken_controllers_ptys_and_its_late_disconnect_records_none() {
        let hub = server_hub();
        let broken = register(&hub, Box::new(FailingWriter));
        hub.emit_data(1, 0, b"busy");
        let summary = SessionSummary {
            pty_id: 1,
            pid: 4242,
            pts_name: None,
            cols: 80,
            rows: 24,
            is_alive: true,
            fg_pgid: 0,
            has_job: false,
            uses_system_conpty: false,
            meta: None,
        };
        register_with(&hub, Box::new(io::sink()), &[summary]);
        // PTY 2 is the successor's own spawn: the broken controller's late disconnect must not take it.
        hub.disconnect_epoch(broken, vec![1, 2]);
        assert_eq!(hub.due_crash_orphans(Duration::ZERO), vec![1]);
    }

    #[test]
    fn replay_ring_buffer_caps_vec_capacity_to_512k_across_non_power_of_two_chunks() {
        let mut ring = ReplayRingBuffer::default();
        let mut all = Vec::with_capacity(1024 * 1024);
        let mut chunk = [0u8; 63];
        for i in 0u32..(1024 * 1024 / 63 + 1) {
            for (j, byte) in chunk.iter_mut().enumerate() {
                *byte = ((i as usize + j) % 251) as u8;
            }
            ring.push(&chunk);
            all.extend_from_slice(&chunk);
            assert!(
                ring.buf.capacity() <= REPLAY_RING_BUFFER_BYTES,
                "capacity {} exceeded {}",
                ring.buf.capacity(),
                REPLAY_RING_BUFFER_BYTES
            );
        }
        assert!(ring.truncated);
        let snap = ring.snapshot();
        assert_eq!(snap.len(), REPLAY_RING_BUFFER_BYTES);
        assert_eq!(snap.as_slice(), &all[all.len() - REPLAY_RING_BUFFER_BYTES..]);
    }

    fn exit_event(pty_id: u32) -> HostEvent {
        HostEvent::Exit {
            pty_id,
            exit_code: 7,
            signal: None,
        }
    }

    #[test]
    fn reconnect_buffer_evicts_oldest_data_but_keeps_events() {
        let mut buffer = SessionReconnectBuffer::default();
        buffer.push_event(exit_event(9));
        let chunks: Vec<Vec<u8>> = (0..5u8).map(|i| vec![b'a' + i; 1024 * 1024]).collect();
        for chunk in &chunks {
            buffer.push_data(9, chunk);
        }

        assert_eq!(buffer.data_bytes, MAX_RECONNECT_BUFFER_BYTES);
        assert_eq!(buffer.dropped_bytes, chunks[0].len() as u64);
        assert_eq!(buffer.frames.len(), 5);
        assert!(matches!(
            buffer.frames.front(),
            Some(BufferedFrame::Event(HostEvent::Exit { pty_id: 9, .. }))
        ));
        let retained: Vec<&[u8]> = buffer
            .frames
            .iter()
            .filter_map(|frame| match frame {
                BufferedFrame::Data { bytes, .. } => Some(bytes.as_slice()),
                BufferedFrame::Event(_) => None,
            })
            .collect();
        assert_eq!(retained.len(), 4);
        for (frame, expected) in retained.iter().zip(&chunks[1..]) {
            assert_eq!(*frame, expected.as_slice());
        }
    }

    #[test]
    fn reconnect_buffer_truncates_an_oversized_chunk_to_the_newest_bytes() {
        let mut buffer = SessionReconnectBuffer::default();
        buffer.push_event(HostEvent::InputClosed {
            pty_id: 3,
            reason: "closed".to_string(),
        });
        let mut oversized = vec![b'p'; 4096];
        oversized.extend(std::iter::repeat_n(b's', MAX_RECONNECT_BUFFER_BYTES));
        buffer.push_data(3, &oversized);

        assert_eq!(buffer.data_bytes, MAX_RECONNECT_BUFFER_BYTES);
        assert_eq!(buffer.dropped_bytes, 4096);
        assert_eq!(buffer.frames.len(), 2);
        assert!(matches!(
            buffer.frames.front(),
            Some(BufferedFrame::Event(HostEvent::InputClosed {
                pty_id: 3,
                ..
            }))
        ));
        let Some(BufferedFrame::Data { bytes, .. }) = buffer.frames.back() else {
            panic!("expected the retained data frame");
        };
        assert_eq!(bytes, &vec![b's'; MAX_RECONNECT_BUFFER_BYTES]);
    }
}
