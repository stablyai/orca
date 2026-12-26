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
        shutdown_flag: Arc<AtomicBool>,
        shutdown_cvar: Arc<(Mutex<bool>, Condvar)>,
        shutdown_wake: Arc<dyn Fn() + Send + Sync>,
    },
}

pub struct ControllerRegistration<'a> {
    pub claim_controller: bool,
    pub handover_id: Option<String>,
    pub start_buffered: bool,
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
            state: Box::new(Mutex::new(ServerHubState {
                controller_epoch: 0,
                handover: HandoverWindow::Closed,
                active: None,
                pending: HashMap::new(),
                replay_buffers: HashMap::new(),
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
            HubInner::Server { state, .. } => {
                let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
                if !bytes.is_empty() {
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

/// Output already in the socket still prints after Ctrl+C, and Linux holds about 208 KB by default.
#[cfg(target_os = "linux")]
fn limit_unread_output(fd: std::os::fd::RawFd) {
    // Linux doubles this.
    let bytes: libc::c_int = 32 * 1024;
    // SAFETY: `fd` is a live socket and `bytes` outlives the call. On failure the default stays.
    unsafe {
        libc::setsockopt(
            fd,
            libc::SOL_SOCKET,
            libc::SO_SNDBUF,
            (&raw const bytes).cast(),
            std::mem::size_of_val(&bytes) as libc::socklen_t,
        );
    }
}

#[cfg(unix)]
struct SharedUnixStream(Arc<std::os::unix::net::UnixStream>);

#[cfg(unix)]
impl Read for SharedUnixStream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        (&*self.0).read(buf)
    }
}

#[cfg(unix)]
impl Write for SharedUnixStream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        (&*self.0).write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        (&*self.0).flush()
    }
}

#[cfg(unix)]
fn set_fd_cloexec_nonblock(fd: std::os::unix::io::RawFd) {
    // SAFETY: fd is a valid pipe descriptor owned by PlatformListener.
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFD);
        if flags >= 0 {
            libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC);
        }
        let status = libc::fcntl(fd, libc::F_GETFL);
        if status >= 0 {
            libc::fcntl(fd, libc::F_SETFL, status | libc::O_NONBLOCK);
        }
    }
}

#[cfg(unix)]
pub struct PlatformListener {
    listener: std::os::unix::net::UnixListener,
    socket_path: std::path::PathBuf,
    wake_read_fd: std::os::unix::io::RawFd,
    wake_write_fd: Arc<Mutex<Option<std::os::unix::io::RawFd>>>,
}

#[cfg(unix)]
impl Drop for PlatformListener {
    fn drop(&mut self) {
        let write_fd = {
            let mut guard = self.wake_write_fd.lock().unwrap_or_else(|e| e.into_inner());
            guard.take()
        };
        // SAFETY: wake_read_fd and wake_write_fd are owned pipe descriptors created by bind().
        unsafe {
            libc::close(self.wake_read_fd);
            if let Some(fd) = write_fd {
                libc::close(fd);
            }
        }
    }
}

#[cfg(unix)]
impl PlatformListener {
    pub fn bind(endpoint: &str) -> Result<Self, (i32, String)> {
        use std::ffi::CString;
        use std::os::unix::net::{UnixListener, UnixStream};

        let socket_path = std::path::PathBuf::from(endpoint);
        if socket_path.exists() {
            // Never clobber an already-running detached PTY host.
            if UnixStream::connect(&socket_path).is_ok() {
                return Err((2, format!("endpoint {endpoint} is already occupied")));
            }
            let _ = std::fs::remove_file(&socket_path);
        }
        let listener = UnixListener::bind(&socket_path)
            .map_err(|err| (1, format!("bind unix socket {endpoint}: {err}")))?;
        if let Ok(c_path) = CString::new(endpoint) {
            // SAFETY: c_path is a NUL-terminated path string; chmod restricts socket to owner only.
            unsafe {
                libc::chmod(c_path.as_ptr(), 0o600);
            }
        }
        listener
            .set_nonblocking(true)
            .map_err(|err| (1, format!("set_nonblocking on {endpoint}: {err}")))?;
        let mut wake_fds = [0 as std::os::unix::io::RawFd; 2];
        // SAFETY: wake_fds has space for 2 pipe descriptors.
        if unsafe { libc::pipe(wake_fds.as_mut_ptr()) } != 0 {
            let err = io::Error::last_os_error();
            let _ = std::fs::remove_file(&socket_path);
            return Err((1, format!("create wakeup pipe: {err}")));
        }
        set_fd_cloexec_nonblock(wake_fds[0]);
        set_fd_cloexec_nonblock(wake_fds[1]);
        Ok(Self {
            listener,
            socket_path,
            wake_read_fd: wake_fds[0],
            wake_write_fd: Arc::new(Mutex::new(Some(wake_fds[1]))),
        })
    }

    pub fn wake_handle(&self) -> Arc<dyn Fn() + Send + Sync> {
        let wake_write_fd = Arc::clone(&self.wake_write_fd);
        Arc::new(move || {
            let guard = wake_write_fd.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(fd) = *guard {
                let byte: u8 = 1;
                // SAFETY: fd is held open under the mutex; non-blocking write wakes poll(2).
                unsafe {
                    let _ = libc::write(fd, (&byte as *const u8).cast::<libc::c_void>(), 1);
                }
            }
        })
    }

    pub fn accept_poll(
        &self,
        shutdown_flag: &AtomicBool,
    ) -> Result<Option<AcceptedConnection>, io::Error> {
        use std::net::Shutdown;
        use std::os::unix::io::AsRawFd;

        loop {
            if shutdown_flag.load(Ordering::Acquire) {
                return Ok(None);
            }
            match self.listener.accept() {
                Ok((stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    if !verify_unix_peer_uid(stream.as_raw_fd()) {
                        let _ = stream.shutdown(Shutdown::Both);
                        continue;
                    }
                    #[cfg(target_os = "linux")]
                    limit_unread_output(stream.as_raw_fd());
                    let shared = Arc::new(stream);
                    let cancel_stream = Arc::clone(&shared);
                    let timeout_stream = Arc::clone(&shared);
                    return Ok(Some(AcceptedConnection {
                        reader: Box::new(SharedUnixStream(Arc::clone(&shared))),
                        writer: Box::new(SharedUnixStream(shared)),
                        cancel: Arc::new(move || {
                            let _ = cancel_stream.shutdown(Shutdown::Both);
                        }),
                        set_read_timeout: Box::new(move |dur| {
                            let _ = timeout_stream.set_read_timeout(dur);
                        }),
                    }));
                }
                Err(ref err) if err.kind() == io::ErrorKind::WouldBlock => {
                    let mut pfds = [
                        libc::pollfd {
                            fd: self.listener.as_raw_fd(),
                            events: libc::POLLIN,
                            revents: 0,
                        },
                        libc::pollfd {
                            fd: self.wake_read_fd,
                            events: libc::POLLIN,
                            revents: 0,
                        },
                    ];
                    // SAFETY: pfds points to 2 valid pollfd entries for the duration of poll(2).
                    let rc =
                        unsafe { libc::poll(pfds.as_mut_ptr(), pfds.len() as libc::nfds_t, -1) };
                    if rc < 0 {
                        let poll_err = io::Error::last_os_error();
                        if poll_err.kind() == io::ErrorKind::Interrupted {
                            continue;
                        }
                        return Err(poll_err);
                    }
                    if (pfds[1].revents & libc::POLLIN) != 0 {
                        let mut drain = [0u8; 64];
                        // SAFETY: wake_read_fd is a valid non-blocking pipe descriptor.
                        unsafe {
                            while libc::read(
                                self.wake_read_fd,
                                drain.as_mut_ptr().cast::<libc::c_void>(),
                                drain.len(),
                            ) > 0
                            {}
                        }
                    }
                }
                Err(ref err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(err) => return Err(err),
            }
        }
    }

    pub fn cleanup(&self) {
        let _ = std::fs::remove_file(&self.socket_path);
    }
}

#[cfg(unix)]
fn verify_unix_peer_uid(fd: std::os::unix::io::RawFd) -> bool {
    // SAFETY: geteuid() is always safe to call.
    let expected_uid = unsafe { libc::geteuid() };
    #[cfg(any(target_os = "macos", target_os = "freebsd", target_os = "openbsd"))]
    {
        let mut euid: libc::uid_t = 0;
        let mut egid: libc::gid_t = 0;
        // SAFETY: getpeereid writes peer credentials for a valid connected Unix domain socket fd.
        let rc = unsafe { libc::getpeereid(fd, &mut euid, &mut egid) };
        rc == 0 && euid == expected_uid
    }
    #[cfg(target_os = "linux")]
    {
        let mut cred = libc::ucred {
            pid: 0,
            uid: 0,
            gid: 0,
        };
        let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
        // SAFETY: getsockopt(SO_PEERCRED) writes a valid libc::ucred for a Unix domain socket fd.
        let rc = unsafe {
            libc::getsockopt(
                fd,
                libc::SOL_SOCKET,
                libc::SO_PEERCRED,
                (&mut cred as *mut libc::ucred).cast::<libc::c_void>(),
                &mut len,
            )
        };
        rc == 0 && cred.uid == expected_uid
    }
}

#[cfg(windows)]
mod win_pipe {
    use super::AcceptedConnection;
    use std::ffi::c_void;
    use std::io::{self, Read, Write};
    use std::ptr;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    const PIPE_ACCESS_DUPLEX: u32 = 0x0000_0003;
    const FILE_FLAG_OVERLAPPED: u32 = 0x4000_0000;
    const FILE_FLAG_FIRST_PIPE_INSTANCE: u32 = 0x0008_0000;
    const PIPE_TYPE_BYTE: u32 = 0x0000_0000;
    const PIPE_READMODE_BYTE: u32 = 0x0000_0000;
    const PIPE_WAIT: u32 = 0x0000_0000;
    const PIPE_REJECT_REMOTE_CLIENTS: u32 = 0x0000_0008;
    const PIPE_UNLIMITED_INSTANCES: u32 = 255;
    const ERROR_IO_PENDING: u32 = 997;
    const ERROR_PIPE_CONNECTED: u32 = 535;
    const ERROR_BROKEN_PIPE: u32 = 109;
    const ERROR_PIPE_BUSY: u32 = 231;
    const ERROR_ACCESS_DENIED: u32 = 5;
    const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
    const TOKEN_QUERY: u32 = 0x0008;
    const TOKEN_USER_INFO_CLASS: u32 = 1;
    const SDDL_REVISION_1: u32 = 1;
    const WAIT_OBJECT_0: u32 = 0;
    const WAIT_TIMEOUT: u32 = 258;
    const INFINITE: u32 = 0xFFFF_FFFF;

    #[repr(C)]
    struct SecurityAttributes {
        n_length: u32,
        lp_security_descriptor: *mut c_void,
        b_inherit_handle: i32,
    }

    #[repr(C)]
    struct Overlapped {
        internal: usize,
        internal_high: usize,
        offset: u32,
        offset_high: u32,
        h_event: *mut c_void,
    }

    #[repr(C)]
    struct SidAndAttributes {
        sid: *mut c_void,
        attributes: u32,
    }

    #[repr(C)]
    struct TokenUser {
        user: SidAndAttributes,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateNamedPipeW(
            lp_name: *const u16,
            dw_open_mode: u32,
            dw_pipe_mode: u32,
            n_max_instances: u32,
            n_out_buffer_size: u32,
            n_in_buffer_size: u32,
            n_default_time_out: u32,
            lp_security_attributes: *mut SecurityAttributes,
        ) -> *mut c_void;
        fn ConnectNamedPipe(h_named_pipe: *mut c_void, lp_overlapped: *mut Overlapped) -> i32;
        fn DisconnectNamedPipe(h_named_pipe: *mut c_void) -> i32;
        fn ReadFile(
            h_file: *mut c_void,
            lp_buffer: *mut c_void,
            n_number_of_bytes_to_read: u32,
            lp_number_of_bytes_read: *mut u32,
            lp_overlapped: *mut Overlapped,
        ) -> i32;
        fn WriteFile(
            h_file: *mut c_void,
            lp_buffer: *const c_void,
            n_number_of_bytes_to_write: u32,
            lp_number_of_bytes_written: *mut u32,
            lp_overlapped: *mut Overlapped,
        ) -> i32;
        fn CreateEventW(
            lp_event_attributes: *mut c_void,
            b_manual_reset: i32,
            b_initial_state: i32,
            lp_name: *const u16,
        ) -> *mut c_void;
        fn SetEvent(h_event: *mut c_void) -> i32;
        fn WaitForSingleObject(h_handle: *mut c_void, dw_milliseconds: u32) -> u32;
        fn WaitForMultipleObjects(
            n_count: u32,
            lp_handles: *const *mut c_void,
            b_wait_all: i32,
            dw_milliseconds: u32,
        ) -> u32;
        fn GetOverlappedResult(
            h_file: *mut c_void,
            lp_overlapped: *mut Overlapped,
            lp_number_of_bytes_transferred: *mut u32,
            b_wait: i32,
        ) -> i32;
        fn CancelIoEx(h_file: *mut c_void, lp_overlapped: *mut Overlapped) -> i32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
        fn GetLastError() -> u32;
        fn GetCurrentProcess() -> *mut c_void;
        fn LocalFree(h_mem: *mut c_void) -> *mut c_void;
    }

    #[link(name = "advapi32")]
    extern "system" {
        fn OpenProcessToken(
            process_handle: *mut c_void,
            desired_access: u32,
            token_handle: *mut *mut c_void,
        ) -> i32;
        fn GetTokenInformation(
            token_handle: *mut c_void,
            token_information_class: u32,
            token_information: *mut c_void,
            token_information_length: u32,
            return_length: *mut u32,
        ) -> i32;
        fn ConvertSidToStringSidW(sid: *mut c_void, string_sid: *mut *mut u16) -> i32;
        fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
            string_security_descriptor: *const u16,
            string_sd_revision: u32,
            security_descriptor: *mut *mut c_void,
            security_descriptor_size: *mut u32,
        ) -> i32;
    }

    fn invalid_handle() -> *mut c_void {
        -1isize as *mut c_void
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    struct OwnedSecurityDescriptor(*mut c_void);

    // SAFETY: Windows security descriptors allocated by LocalAlloc are immutable once built.
    unsafe impl Send for OwnedSecurityDescriptor {}
    // SAFETY: Windows security descriptors allocated by LocalAlloc are immutable once built.
    unsafe impl Sync for OwnedSecurityDescriptor {}

    impl Drop for OwnedSecurityDescriptor {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: pointer was allocated by ConvertStringSecurityDescriptorToSecurityDescriptorW.
                unsafe {
                    LocalFree(self.0);
                }
            }
        }
    }

    fn build_owner_only_sd() -> Result<OwnedSecurityDescriptor, String> {
        let mut token: *mut c_void = ptr::null_mut();
        // SAFETY: GetCurrentProcess returns pseudo-handle; OpenProcessToken initializes `token`.
        let ok = unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) };
        if ok == 0 || token.is_null() {
            return Err("OpenProcessToken failed".to_string());
        }
        struct TokenGuard(*mut c_void);
        impl Drop for TokenGuard {
            fn drop(&mut self) {
                // SAFETY: valid handle returned by OpenProcessToken.
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
        let _token_guard = TokenGuard(token);

        let mut needed: u32 = 0;
        // SAFETY: querying required buffer size with null buffer returns ERROR_INSUFFICIENT_BUFFER.
        unsafe {
            GetTokenInformation(token, TOKEN_USER_INFO_CLASS, ptr::null_mut(), 0, &mut needed);
        }
        // SAFETY: GetLastError reads thread-local Win32 error code.
        let err = unsafe { GetLastError() };
        if needed == 0 || err != ERROR_INSUFFICIENT_BUFFER {
            return Err(format!("GetTokenInformation size failed: {err}"));
        }
        let word_count = (needed as usize).div_ceil(std::mem::size_of::<usize>());
        let mut buf = vec![0usize; word_count];
        // SAFETY: `buf` is pointer-aligned and at least `needed` bytes writable.
        let ok = unsafe {
            GetTokenInformation(
                token,
                TOKEN_USER_INFO_CLASS,
                buf.as_mut_ptr().cast::<c_void>(),
                needed,
                &mut needed,
            )
        };
        if ok == 0 {
            return Err("GetTokenInformation failed".to_string());
        }
        // SAFETY: buffer begins with TOKEN_USER as populated by GetTokenInformation(TokenUser).
        let user_sid = unsafe { (*(buf.as_ptr().cast::<TokenUser>())).user.sid };
        let mut sid_ptr: *mut u16 = ptr::null_mut();
        // SAFETY: ConvertSidToStringSidW allocates a wide NUL-terminated SID string via LocalAlloc.
        let ok = unsafe { ConvertSidToStringSidW(user_sid, &mut sid_ptr) };
        if ok == 0 || sid_ptr.is_null() {
            return Err("ConvertSidToStringSidW failed".to_string());
        }
        let sid_str = {
            let mut len = 0usize;
            // SAFETY: sid_ptr is NUL-terminated wide string allocated by Windows.
            unsafe {
                while *sid_ptr.add(len) != 0 {
                    len += 1;
                }
                let slice = std::slice::from_raw_parts(sid_ptr, len);
                let s = String::from_utf16_lossy(slice);
                LocalFree(sid_ptr.cast::<c_void>());
                s
            }
        };
        let sddl = to_wide(&format!("D:P(A;;GA;;;{sid_str})"));
        let mut sd: *mut c_void = ptr::null_mut();
        // SAFETY: converts valid wide SDDL string into LocalAlloc security descriptor.
        let ok = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut sd,
                ptr::null_mut(),
            )
        };
        if ok == 0 || sd.is_null() {
            return Err("ConvertStringSecurityDescriptorToSecurityDescriptorW failed".to_string());
        }
        Ok(OwnedSecurityDescriptor(sd))
    }

    struct OwnedPipeHandle {
        raw: *mut c_void,
        cancelled: AtomicBool,
    }

    // SAFETY: Win32 overlapped pipe handles can be shared across reader/writer threads.
    unsafe impl Send for OwnedPipeHandle {}
    // SAFETY: Win32 overlapped pipe handles can be shared across reader/writer threads.
    unsafe impl Sync for OwnedPipeHandle {}

    impl OwnedPipeHandle {
        fn cancel(&self) {
            if !self.cancelled.swap(true, Ordering::AcqRel) {
                // SAFETY: CancelIoEx cancels pending overlapped I/O on a valid open pipe handle.
                unsafe {
                    CancelIoEx(self.raw, ptr::null_mut());
                }
            }
        }
    }

    impl Drop for OwnedPipeHandle {
        fn drop(&mut self) {
            // SAFETY: DisconnectNamedPipe + CloseHandle release our owned server pipe instance.
            unsafe {
                DisconnectNamedPipe(self.raw);
                CloseHandle(self.raw);
            }
        }
    }

    struct OwnedEvent(*mut c_void);

    // SAFETY: Win32 manual-reset event handles can be moved across threads.
    unsafe impl Send for OwnedEvent {}
    // SAFETY: Win32 manual-reset event handles can be waited on and signaled across threads.
    unsafe impl Sync for OwnedEvent {}

    impl OwnedEvent {
        fn new() -> io::Result<Self> {
            // SAFETY: creates an unnamed manual-reset event.
            let h = unsafe { CreateEventW(ptr::null_mut(), 1, 0, ptr::null()) };
            if h.is_null() {
                return Err(io::Error::last_os_error());
            }
            Ok(Self(h))
        }

        fn signal(&self) {
            // SAFETY: signals a valid manual-reset event handle created by CreateEventW.
            unsafe {
                let _ = SetEvent(self.0);
            }
        }
    }

    impl Drop for OwnedEvent {
        fn drop(&mut self) {
            // SAFETY: closes event handle created by CreateEventW.
            unsafe {
                CloseHandle(self.0);
            }
        }
    }

    struct OverlappedPipeReader {
        pipe: Arc<OwnedPipeHandle>,
        event: OwnedEvent,
        timeout_ms: Arc<std::sync::atomic::AtomicU32>,
    }

    impl Read for OverlappedPipeReader {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if self.pipe.cancelled.load(Ordering::Acquire) {
                return Ok(0);
            }
            let mut ov = Overlapped {
                internal: 0,
                internal_high: 0,
                offset: 0,
                offset_high: 0,
                h_event: self.event.0,
            };
            let to_read = buf.len().min(u32::MAX as usize) as u32;
            let mut transferred: u32 = 0;
            // SAFETY: `buf` stays pinned until GetOverlappedResult completes or I/O is cancelled.
            let ok = unsafe {
                ReadFile(
                    self.pipe.raw,
                    buf.as_mut_ptr().cast::<c_void>(),
                    to_read,
                    &mut transferred,
                    &mut ov,
                )
            };
            if ok != 0 {
                return Ok(transferred as usize);
            }
            // SAFETY: GetLastError reads thread-local Win32 error code.
            let err = unsafe { GetLastError() };
            if err == ERROR_BROKEN_PIPE {
                return Ok(0);
            }
            if err != ERROR_IO_PENDING {
                return Err(io::Error::from_raw_os_error(err as i32));
            }
            let wait_ms = self.timeout_ms.load(Ordering::Acquire);
            // SAFETY: waits for the overlapped ReadFile event.
            let wait = unsafe { WaitForSingleObject(self.event.0, wait_ms) };
            if wait == WAIT_TIMEOUT {
                // SAFETY: cancel only this specific overlapped read before returning so `buf` is not aliased.
                unsafe {
                    CancelIoEx(self.pipe.raw, &mut ov);
                    let mut dummy: u32 = 0;
                    GetOverlappedResult(self.pipe.raw, &mut ov, &mut dummy, 1);
                }
                return Err(io::Error::new(io::ErrorKind::TimedOut, "pipe read timeout"));
            }
            if wait != WAIT_OBJECT_0 {
                return Err(io::Error::last_os_error());
            }
            // SAFETY: overlapped ReadFile completed; retrieve transferred byte count.
            let res = unsafe { GetOverlappedResult(self.pipe.raw, &mut ov, &mut transferred, 1) };
            if res == 0 {
                // SAFETY: GetLastError reads thread-local Win32 error code.
                let err = unsafe { GetLastError() };
                if err == ERROR_BROKEN_PIPE {
                    return Ok(0);
                }
                return Err(io::Error::from_raw_os_error(err as i32));
            }
            Ok(transferred as usize)
        }
    }

    struct OverlappedPipeWriter {
        pipe: Arc<OwnedPipeHandle>,
        event: OwnedEvent,
    }

    impl Write for OverlappedPipeWriter {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            if self.pipe.cancelled.load(Ordering::Acquire) {
                return Err(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    "pipe controller closed",
                ));
            }
            let mut ov = Overlapped {
                internal: 0,
                internal_high: 0,
                offset: 0,
                offset_high: 0,
                h_event: self.event.0,
            };
            let to_write = buf.len().min(u32::MAX as usize) as u32;
            let mut transferred: u32 = 0;
            // SAFETY: `buf` remains live until GetOverlappedResult completes.
            let ok = unsafe {
                WriteFile(
                    self.pipe.raw,
                    buf.as_ptr().cast::<c_void>(),
                    to_write,
                    &mut transferred,
                    &mut ov,
                )
            };
            if ok != 0 {
                return Ok(transferred as usize);
            }
            // SAFETY: GetLastError reads thread-local Win32 error code.
            let err = unsafe { GetLastError() };
            if err != ERROR_IO_PENDING {
                return Err(io::Error::from_raw_os_error(err as i32));
            }
            // SAFETY: waits for overlapped WriteFile completion.
            let res = unsafe { GetOverlappedResult(self.pipe.raw, &mut ov, &mut transferred, 1) };
            if res == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(transferred as usize)
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    pub struct PlatformListener {
        pipe_name_wide: Vec<u16>,
        sd: OwnedSecurityDescriptor,
        pending_first: std::sync::Mutex<Option<*mut c_void>>,
        shutdown_event: Arc<OwnedEvent>,
    }

    // SAFETY: `pending_first` holds an owned server pipe handle moved to accept loop on one thread.
    unsafe impl Send for PlatformListener {}

    impl PlatformListener {
        pub fn bind(endpoint: &str) -> Result<Self, (i32, String)> {
            let sd = build_owner_only_sd().map_err(|err| (1, err))?;
            let pipe_name_wide = to_wide(endpoint);
            let shutdown_event = Arc::new(
                OwnedEvent::new().map_err(|err| (1, format!("CreateEventW failed: {err}")))?,
            );
            let first = Self::create_instance(&pipe_name_wide, &sd, true)?;
            Ok(Self {
                pipe_name_wide,
                sd,
                pending_first: std::sync::Mutex::new(Some(first)),
                shutdown_event,
            })
        }

        pub fn wake_handle(&self) -> Arc<dyn Fn() + Send + Sync> {
            let event = Arc::clone(&self.shutdown_event);
            Arc::new(move || event.signal())
        }

        fn create_instance(
            pipe_name_wide: &[u16],
            sd: &OwnedSecurityDescriptor,
            first: bool,
        ) -> Result<*mut c_void, (i32, String)> {
            let mut sa = SecurityAttributes {
                n_length: std::mem::size_of::<SecurityAttributes>() as u32,
                lp_security_descriptor: sd.0,
                b_inherit_handle: 0,
            };
            let mut open_mode = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED;
            if first {
                open_mode |= FILE_FLAG_FIRST_PIPE_INSTANCE;
            }
            // SAFETY: creates a named pipe with owner-only DACL and remote clients rejected.
            let h = unsafe {
                CreateNamedPipeW(
                    pipe_name_wide.as_ptr(),
                    open_mode,
                    PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                    PIPE_UNLIMITED_INSTANCES,
                    64 * 1024,
                    64 * 1024,
                    0,
                    &mut sa,
                )
            };
            if h == invalid_handle() || h.is_null() {
                // SAFETY: GetLastError reads thread-local Win32 error code.
                let err = unsafe { GetLastError() };
                let code = if first && (err == ERROR_ACCESS_DENIED || err == ERROR_PIPE_BUSY) {
                    2
                } else {
                    1
                };
                return Err((code, format!("CreateNamedPipeW failed: {err}")));
            }
            Ok(h)
        }

        pub fn accept_poll(
            &self,
            shutdown_flag: &AtomicBool,
        ) -> Result<Option<AcceptedConnection>, io::Error> {
            let handle = {
                let mut guard = self
                    .pending_first
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if let Some(first) = guard.take() {
                    first
                } else {
                    Self::create_instance(&self.pipe_name_wide, &self.sd, false)
                        .map_err(|(_, msg)| io::Error::other(msg))?
                }
            };
            let event = OwnedEvent::new()?;
            let mut ov = Overlapped {
                internal: 0,
                internal_high: 0,
                offset: 0,
                offset_high: 0,
                h_event: event.0,
            };
            // SAFETY: overlapped ConnectNamedPipe on valid server pipe handle.
            let ok = unsafe { ConnectNamedPipe(handle, &mut ov) };
            let mut connected = ok != 0;
            if !connected {
                // SAFETY: GetLastError reads thread-local Win32 error code.
                let err = unsafe { GetLastError() };
                if err == ERROR_PIPE_CONNECTED {
                    connected = true;
                } else if err == ERROR_IO_PENDING {
                    let handles = [event.0, self.shutdown_event.0];
                    loop {
                        if shutdown_flag.load(Ordering::Acquire) {
                            // SAFETY: cancel pending ConnectNamedPipe before closing handle.
                            unsafe {
                                CancelIoEx(handle, &mut ov);
                                let mut dummy: u32 = 0;
                                GetOverlappedResult(handle, &mut ov, &mut dummy, 1);
                                CloseHandle(handle);
                            }
                            return Ok(None);
                        }
                        // SAFETY: wait on either ConnectNamedPipe completion or shutdown_event.
                        let wait = unsafe {
                            WaitForMultipleObjects(
                                handles.len() as u32,
                                handles.as_ptr(),
                                0,
                                INFINITE,
                            )
                        };
                        if wait == WAIT_OBJECT_0 {
                            let mut dummy: u32 = 0;
                            // SAFETY: ConnectNamedPipe event signaled.
                            let res = unsafe { GetOverlappedResult(handle, &mut ov, &mut dummy, 1) };
                            if res != 0 {
                                connected = true;
                                break;
                            }
                            // SAFETY: close failed handle before returning error.
                            unsafe {
                                CloseHandle(handle);
                            }
                            return Err(io::Error::last_os_error());
                        } else if wait == WAIT_OBJECT_0 + 1 {
                            continue;
                        } else {
                            // SAFETY: cancel overlapped op before closing handle on wait failure.
                            unsafe {
                                CancelIoEx(handle, &mut ov);
                                let mut dummy: u32 = 0;
                                GetOverlappedResult(handle, &mut ov, &mut dummy, 1);
                                CloseHandle(handle);
                            }
                            return Err(io::Error::last_os_error());
                        }
                    }
                } else {
                    // SAFETY: close handle on ConnectNamedPipe failure.
                    unsafe {
                        CloseHandle(handle);
                    }
                    return Err(io::Error::from_raw_os_error(err as i32));
                }
            }
            if !connected {
                // SAFETY: handle is unused.
                unsafe {
                    CloseHandle(handle);
                }
                return Ok(None);
            }
            // Pre-create the next listening pipe instance before returning so the next client
            // (e.g. probe followed immediately by connect) never sees a zero-instance ENOENT/EBUSY gap.
            if !shutdown_flag.load(Ordering::Acquire) {
                if let Ok(next_handle) =
                    Self::create_instance(&self.pipe_name_wide, &self.sd, false)
                {
                    let mut guard = self
                        .pending_first
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    if guard.is_none() {
                        *guard = Some(next_handle);
                    } else {
                        // SAFETY: closes redundant handle if another instance was already queued.
                        unsafe {
                            CloseHandle(next_handle);
                        }
                    }
                }
            }
            let pipe = Arc::new(OwnedPipeHandle {
                raw: handle,
                cancelled: AtomicBool::new(false),
            });
            let timeout_ms = Arc::new(std::sync::atomic::AtomicU32::new(INFINITE));
            let reader = OverlappedPipeReader {
                pipe: Arc::clone(&pipe),
                event: OwnedEvent::new()?,
                timeout_ms: Arc::clone(&timeout_ms),
            };
            let writer = OverlappedPipeWriter {
                pipe: Arc::clone(&pipe),
                event: OwnedEvent::new()?,
            };
            let cancel_pipe = Arc::clone(&pipe);
            let timeout_setter = Arc::clone(&timeout_ms);
            Ok(Some(AcceptedConnection {
                reader: Box::new(reader),
                writer: Box::new(writer),
                cancel: Arc::new(move || cancel_pipe.cancel()),
                set_read_timeout: Box::new(move |dur| {
                    let ms = dur
                        .map(|d| d.as_millis().min((INFINITE - 1) as u128) as u32)
                        .unwrap_or(INFINITE);
                    timeout_setter.store(ms, Ordering::Release);
                }),
            }))
        }

        pub fn cleanup(&self) {
            let mut guard = self
                .pending_first
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Some(first) = guard.take() {
                // SAFETY: closes unused server pipe instance on shutdown.
                unsafe {
                    CloseHandle(first);
                }
            }
        }
    }
}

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
