use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{self, Write};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};

const MAX_PENDING_EVENT_BATCHES: usize = 32;
const MAX_PENDING_CONTROL_LINES: usize = 4096;

/// Serializes NDJSON while escaping U+2028/U+2029 so JS line readers never split a frame.
fn serialize_ndjson_line<T: Serialize>(msg: &T) -> serde_json::Result<String> {
    let raw = serde_json::to_string(msg)?;
    if raw.contains('\u{2028}') || raw.contains('\u{2029}') {
        Ok(raw
            .replace('\u{2028}', "\\u2028")
            .replace('\u{2029}', "\\u2029"))
    } else {
        Ok(raw)
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatcherSubscribeOptions {
    #[serde(default)]
    pub ignore: Vec<String>,
    #[serde(default)]
    pub ignore_paths: Vec<String>,
    #[serde(default)]
    pub ignore_globs: Vec<String>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub include: Vec<String>,
    #[serde(default)]
    pub backend: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatcherDeliveryOptions {
    #[serde(default)]
    pub include_directory_metadata: bool,
    #[serde(default)]
    pub max_events_per_batch: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
pub enum HostToWatcherMessage {
    Subscribe {
        id: u64,
        dir: String,
        opts: WatcherSubscribeOptions,
        #[serde(default)]
        delivery: WatcherDeliveryOptions,
    },
    Unsubscribe {
        id: u64,
    },
    CancelSubscribe {
        id: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatcherEvent {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_directory: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
pub enum WatcherToHostMessage {
    SubscribeStarted { id: u64 },
    Subscribed { id: u64 },
    SubscribeFailed { id: u64, message: String },
    Events { id: u64, events: Vec<WatcherEvent> },
    Overflow { id: u64 },
    WatchError { id: u64, message: String },
    Unsubscribed { id: u64 },
    #[allow(dead_code)]
    UnsubscribeFailed { id: u64, message: String },
    CancelRequiresRestart { id: u64 },
    DeliveryHealth { state: &'static str },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeliveryHealthState {
    Healthy,
    Stalled,
    Unknown,
}

impl DeliveryHealthState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Healthy => "healthy",
            Self::Stalled => "stalled",
            Self::Unknown => "unknown",
        }
    }

    pub fn from_str(value: &str) -> Option<Self> {
        match value {
            "healthy" => Some(Self::Healthy),
            "stalled" => Some(Self::Stalled),
            "unknown" => Some(Self::Unknown),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EventEnqueueCheck {
    Drop,
    Suppressed,
    Overflowed,
    Ready,
}

struct ControlLine {
    line: String,
    overflow_id: Option<u64>,
    subscription_id: Option<u64>,
}

struct OutboundQueues {
    control: VecDeque<ControlLine>,
    events: VecDeque<(u64, u64, String)>,
    pending_overflows: VecDeque<u64>,
    overflow_queued: HashSet<u64>,
    active_generations: HashMap<u64, u64>,
    next_generation: u64,
    queue_stalled: bool,
    canary_health: Option<DeliveryHealthState>,
    published_health: Option<DeliveryHealthState>,
    pending_health: Option<DeliveryHealthState>,
    closed: bool,
}

impl OutboundQueues {
    fn new() -> Self {
        Self {
            control: VecDeque::new(),
            events: VecDeque::new(),
            pending_overflows: VecDeque::new(),
            overflow_queued: HashSet::new(),
            active_generations: HashMap::new(),
            next_generation: 1,
            queue_stalled: false,
            canary_health: None,
            published_health: None,
            pending_health: None,
            closed: false,
        }
    }

    fn begin_generation(&mut self, id: u64) -> u64 {
        let gen_id = self.next_generation;
        self.next_generation = self.next_generation.wrapping_add(1).max(1);
        self.active_generations.insert(id, gen_id);
        self.purge_subscription_data(id);
        gen_id
    }

    fn clear_generation(&mut self, id: u64) {
        self.active_generations.remove(&id);
        self.purge_subscription_data(id);
    }

    fn purge_subscription_data(&mut self, id: u64) {
        self.events.retain(|(queued_id, _, _)| *queued_id != id);
        self.pending_overflows.retain(|queued_id| *queued_id != id);
        self.control
            .retain(|ctrl| ctrl.overflow_id != Some(id) && ctrl.subscription_id != Some(id));
        self.overflow_queued.remove(&id);
        self.clear_queue_stall_if_drained();
    }

    fn effective_health(&self) -> Option<DeliveryHealthState> {
        if self.queue_stalled || self.canary_health == Some(DeliveryHealthState::Stalled) {
            return Some(DeliveryHealthState::Stalled);
        }
        match self.canary_health {
            Some(state) => Some(state),
            None => {
                if self.published_health == Some(DeliveryHealthState::Stalled) {
                    // Queue backpressure cleared before the canary ever proved OS delivery.
                    Some(DeliveryHealthState::Unknown)
                } else {
                    None
                }
            }
        }
    }

    fn sync_delivery_health(&mut self) {
        let next = self.effective_health();
        if next != self.published_health {
            self.published_health = next;
            // Coalesce health transitions into a single bounded slot instead of growing control queue.
            self.pending_health = next;
        }
    }

    fn set_canary_health(&mut self, state: DeliveryHealthState) {
        self.canary_health = Some(state);
        self.sync_delivery_health();
    }

    fn clear_queue_stall_if_drained(&mut self) {
        if self.queue_stalled && self.events.is_empty() && self.overflow_queued.is_empty() {
            self.queue_stalled = false;
            self.sync_delivery_health();
        }
    }

    fn is_empty(&self) -> bool {
        self.pending_health.is_none()
            && self.control.is_empty()
            && self.pending_overflows.is_empty()
            && self.events.is_empty()
    }

    fn is_generation_valid(&self, generation: Option<u64>, id: u64) -> bool {
        match generation {
            Some(expected_gen) => self.active_generations.get(&id).copied() == Some(expected_gen),
            None => true,
        }
    }

    fn check_event_enqueue(&mut self, generation: Option<u64>, id: u64) -> EventEnqueueCheck {
        if self.closed || !self.is_generation_valid(generation, id) {
            return EventEnqueueCheck::Drop;
        }
        if self.overflow_queued.contains(&id) {
            return EventEnqueueCheck::Suppressed;
        }
        if self.events.len() >= MAX_PENDING_EVENT_BATCHES {
            // Collapse outbound pressure for this subscription into a single bounded Overflow
            // without bypassing or inflating the control queue.
            self.events.retain(|(queued_id, _, _)| *queued_id != id);
            if self.overflow_queued.insert(id) {
                self.pending_overflows.push_back(id);
            }
            if !self.queue_stalled {
                self.queue_stalled = true;
                self.sync_delivery_health();
            }
            return EventEnqueueCheck::Overflowed;
        }
        EventEnqueueCheck::Ready
    }

    /// Re-checks queue state after unlocking to serialize, returning `(overflowed, should_notify)`.
    fn enqueue_serialized_event(
        &mut self,
        generation: Option<u64>,
        id: u64,
        line: String,
    ) -> (bool, bool) {
        match self.check_event_enqueue(generation, id) {
            EventEnqueueCheck::Drop => (false, false),
            EventEnqueueCheck::Suppressed => (true, false),
            EventEnqueueCheck::Overflowed => (true, true),
            EventEnqueueCheck::Ready => {
                self.events.push_back((id, generation.unwrap_or(0), line));
                (false, true)
            }
        }
    }

    fn enqueue_overflow(&mut self, generation: Option<u64>, id: u64) -> bool {
        if self.closed || !self.is_generation_valid(generation, id) {
            return false;
        }
        self.events.retain(|(queued_id, _, _)| *queued_id != id);
        if self.overflow_queued.insert(id) {
            self.pending_overflows.push_back(id);
        }
        true
    }

    fn enqueue_serialized_control(
        &mut self,
        generation: Option<u64>,
        msg: &WatcherToHostMessage,
        line: String,
    ) -> bool {
        if self.closed {
            return false;
        }
        match msg {
            WatcherToHostMessage::Unsubscribed { id }
            | WatcherToHostMessage::UnsubscribeFailed { id, .. }
            | WatcherToHostMessage::SubscribeStarted { id } => {
                self.purge_subscription_data(*id);
                self.control.push_back(ControlLine {
                    line,
                    overflow_id: None,
                    subscription_id: None,
                });
                true
            }
            WatcherToHostMessage::WatchError { id, .. } => {
                if !self.is_generation_valid(generation, *id) {
                    return false;
                }
                // Preserve chronological order: flush any queued final Events batch AND any
                // queued Overflow for this subscription ahead of the terminal WatchError frame.
                let mut prior_events: Vec<String> = Vec::new();
                let mut remaining_events = VecDeque::with_capacity(self.events.len());
                while let Some((queued_id, gen_id, ev_line)) = self.events.pop_front() {
                    if queued_id == *id {
                        prior_events.push(ev_line);
                    } else {
                        remaining_events.push_back((queued_id, gen_id, ev_line));
                    }
                }
                self.events = remaining_events;
                for ev_line in prior_events {
                    self.control.push_back(ControlLine {
                        line: ev_line,
                        overflow_id: None,
                        subscription_id: Some(*id),
                    });
                }
                // Promoted Overflow stays in overflow_queued until pop_next/purge drains it.
                if let Some(pos) = self
                    .pending_overflows
                    .iter()
                    .position(|queued_id| queued_id == id)
                {
                    self.pending_overflows.remove(pos);
                    if let Ok(ov_line) =
                        serialize_ndjson_line(&WatcherToHostMessage::Overflow { id: *id })
                    {
                        self.control.push_back(ControlLine {
                            line: ov_line,
                            overflow_id: Some(*id),
                            subscription_id: Some(*id),
                        });
                    } else {
                        self.overflow_queued.remove(id);
                    }
                }
                self.control.push_back(ControlLine {
                    line,
                    overflow_id: None,
                    subscription_id: Some(*id),
                });
                self.clear_queue_stall_if_drained();
                true
            }
            _ => {
                self.control.push_back(ControlLine {
                    line,
                    overflow_id: None,
                    subscription_id: None,
                });
                true
            }
        }
    }

    #[cfg(test)]
    fn enqueue(&mut self, msg: &WatcherToHostMessage) {
        match msg {
            WatcherToHostMessage::DeliveryHealth { state } => {
                if !self.closed {
                    if let Some(parsed) = DeliveryHealthState::from_str(state) {
                        self.set_canary_health(parsed);
                    }
                }
            }
            WatcherToHostMessage::Overflow { id } => {
                let _ = self.enqueue_overflow(None, *id);
            }
            WatcherToHostMessage::Events { id, .. } => {
                if self.check_event_enqueue(None, *id) == EventEnqueueCheck::Ready {
                    if let Ok(line) = serialize_ndjson_line(msg) {
                        let _ = self.enqueue_serialized_event(None, *id, line);
                    }
                }
            }
            _ => {
                if let Ok(line) = serialize_ndjson_line(msg) {
                    let _ = self.enqueue_serialized_control(None, msg, line);
                }
            }
        }
    }

    fn pop_next(&mut self) -> Option<String> {
        if let Some(health) = self.pending_health.take() {
            if let Ok(line) = serialize_ndjson_line(&WatcherToHostMessage::DeliveryHealth {
                state: health.as_str(),
            }) {
                return Some(line);
            }
        }
        // Control replies take priority over event batches (with terminal WatchError carrying
        // any preceding final Events/Overflow for that subscription ahead of it).
        if let Some(ctrl) = self.control.pop_front() {
            if let Some(id) = ctrl.overflow_id {
                self.overflow_queued.remove(&id);
                self.clear_queue_stall_if_drained();
            }
            return Some(ctrl.line);
        }
        if let Some(id) = self.pending_overflows.pop_front() {
            self.overflow_queued.remove(&id);
            self.clear_queue_stall_if_drained();
            if let Ok(line) = serialize_ndjson_line(&WatcherToHostMessage::Overflow { id }) {
                return Some(line);
            }
        }
        if let Some((_, _, ev)) = self.events.pop_front() {
            self.clear_queue_stall_if_drained();
            return Some(ev);
        }
        None
    }
}

#[derive(Clone)]
pub struct NdjsonEmitter {
    inner: Arc<(Mutex<OutboundQueues>, Condvar)>,
    writer_handle: Arc<Mutex<Option<JoinHandle<()>>>>,
}

impl NdjsonEmitter {
    pub fn new() -> io::Result<Self> {
        let inner = Arc::new((Mutex::new(OutboundQueues::new()), Condvar::new()));
        let writer_inner = inner.clone();
        let handle = thread::Builder::new()
            .name("orca-stdout".into())
            .spawn(move || run_stdout_writer(writer_inner))?;
        Ok(Self {
            inner,
            writer_handle: Arc::new(Mutex::new(Some(handle))),
        })
    }

    #[cfg(test)]
    pub(crate) fn new_for_test() -> Self {
        Self {
            inner: Arc::new((Mutex::new(OutboundQueues::new()), Condvar::new())),
            writer_handle: Arc::new(Mutex::new(None)),
        }
    }

    #[cfg(test)]
    pub(crate) fn wait_for_frame(&self, timeout: std::time::Duration) -> Option<String> {
        let (lock, cv) = &*self.inner;
        let deadline = std::time::Instant::now() + timeout;
        let mut queues = lock.lock().ok()?;
        while queues.is_empty() {
            let rem = deadline.saturating_duration_since(std::time::Instant::now());
            if rem.is_zero() {
                return None;
            }
            let (g, _) = cv.wait_timeout(queues, rem).ok()?;
            queues = g;
        }
        queues.pop_next()
    }

    pub fn begin_subscription_generation(&self, id: u64) -> u64 {
        let (lock, _) = &*self.inner;
        lock.lock()
            .map(|mut queues| queues.begin_generation(id))
            .unwrap_or(0)
    }

    pub fn clear_subscription_generation(&self, id: u64) {
        let (lock, _) = &*self.inner;
        if let Ok(mut queues) = lock.lock() {
            queues.clear_generation(id);
        }
    }

    pub fn emit(&self, msg: &WatcherToHostMessage) {
        let _ = self.emit_inner(None, msg);
    }

    /// Emits a generation-fenced subscription frame. Returns `true` if queue backpressure
    /// collapsed events into an `Overflow`.
    pub fn emit_for_gen(&self, generation: u64, msg: &WatcherToHostMessage) -> bool {
        self.emit_inner(Some(generation), msg)
    }

    fn emit_inner(&self, generation: Option<u64>, msg: &WatcherToHostMessage) -> bool {
        self.emit_inner_with(generation, msg, serialize_ndjson_line)
    }

    fn emit_inner_with<F>(
        &self,
        generation: Option<u64>,
        msg: &WatcherToHostMessage,
        serialize: F,
    ) -> bool
    where
        F: FnOnce(&WatcherToHostMessage) -> serde_json::Result<String>,
    {
        let (lock, cv) = &*self.inner;
        match msg {
            WatcherToHostMessage::DeliveryHealth { state } => {
                let Ok(mut queues) = lock.lock() else {
                    return false;
                };
                if queues.closed {
                    return false;
                }
                if let Some(parsed) = DeliveryHealthState::from_str(state) {
                    queues.set_canary_health(parsed);
                    cv.notify_all();
                }
                false
            }
            WatcherToHostMessage::Overflow { id } => {
                let Ok(mut queues) = lock.lock() else {
                    return false;
                };
                if queues.enqueue_overflow(generation, *id) {
                    cv.notify_all();
                }
                false
            }
            WatcherToHostMessage::Events { id, .. } => {
                {
                    let Ok(mut queues) = lock.lock() else {
                        return false;
                    };
                    match queues.check_event_enqueue(generation, *id) {
                        EventEnqueueCheck::Drop => return false,
                        EventEnqueueCheck::Suppressed => return true,
                        EventEnqueueCheck::Overflowed => {
                            cv.notify_all();
                            return true;
                        }
                        EventEnqueueCheck::Ready => {}
                    }
                }
                // Serialize outside the queue mutex so stdout draining and other emitters
                // are not blocked by JSON encoding of event batches.
                let Ok(line) = serialize(msg) else {
                    return false;
                };
                let Ok(mut queues) = lock.lock() else {
                    return false;
                };
                let (overflowed, notify) = queues.enqueue_serialized_event(generation, *id, line);
                if notify {
                    cv.notify_all();
                }
                overflowed
            }
            _ => {
                let Ok(line) = serialize(msg) else {
                    return false;
                };
                let Ok(mut queues) = lock.lock() else {
                    return false;
                };
                while !queues.closed && queues.control.len() >= MAX_PENDING_CONTROL_LINES {
                    queues = match cv.wait(queues) {
                        Ok(g) => g,
                        Err(_) => return false,
                    };
                }
                if queues.enqueue_serialized_control(generation, msg, line) {
                    cv.notify_all();
                }
                false
            }
        }
    }

    pub fn set_canary_health(&self, state: DeliveryHealthState) {
        let (lock, cv) = &*self.inner;
        let Ok(mut queues) = lock.lock() else {
            return;
        };
        if queues.closed {
            return;
        }
        queues.set_canary_health(state);
        cv.notify_all();
    }

    pub fn is_closed(&self) -> bool {
        let (lock, _) = &*self.inner;
        lock.lock().map(|q| q.closed).unwrap_or(true)
    }

    pub fn shutdown(&self) {
        let (lock, cv) = &*self.inner;
        if let Ok(mut queues) = lock.lock() {
            queues.closed = true;
            cv.notify_all();
        }
        if let Ok(mut slot) = self.writer_handle.lock() {
            if let Some(handle) = slot.take() {
                let _ = handle.join();
            }
        }
    }
}

fn run_stdout_writer(inner: Arc<(Mutex<OutboundQueues>, Condvar)>) {
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    let (lock, cv) = &*inner;
    loop {
        let next_line = {
            let Ok(mut queues) = lock.lock() else {
                return;
            };
            while queues.is_empty() {
                if queues.closed {
                    return;
                }
                queues = match cv.wait(queues) {
                    Ok(g) => g,
                    Err(_) => return,
                };
            }
            let item = queues.pop_next();
            if queues.control.len() < MAX_PENDING_CONTROL_LINES {
                cv.notify_all();
            }
            item
        };
        let Some(line) = next_line else {
            continue;
        };
        if out.write_all(line.as_bytes()).is_err()
            || out.write_all(b"\n").is_err()
            || out.flush().is_err()
        {
            if let Ok(mut queues) = lock.lock() {
                queues.closed = true;
                cv.notify_all();
            }
            // Broken parent stdout pipe: exit immediately so we never hang waiting on stdin.
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    /// Drains all frames as `op` labels, with delivery-health frames labeled `delivery-health:<state>`.
    fn drain_frame_labels(queues: &mut OutboundQueues) -> Vec<String> {
        let mut labels = Vec::new();
        while let Some(line) = queues.pop_next() {
            let parsed: Value = serde_json::from_str(&line).expect("valid json");
            let op = parsed.get("op").and_then(Value::as_str).unwrap_or_default();
            labels.push(match parsed.get("state").and_then(Value::as_str) {
                Some(state) if op == "delivery-health" => format!("{op}:{state}"),
                _ => op.to_string(),
            });
        }
        labels
    }

    fn drain_health_states(queues: &mut OutboundQueues) -> Vec<String> {
        drain_frame_labels(queues)
            .iter()
            .filter_map(|label| label.strip_prefix("delivery-health:"))
            .map(str::to_string)
            .collect()
    }

    fn saturate_queue(queues: &mut OutboundQueues, primary_id: u64, overflow_id: u64) {
        for _ in 0..MAX_PENDING_EVENT_BATCHES {
            queues.enqueue(&WatcherToHostMessage::Events {
                id: primary_id,
                events: vec![],
            });
        }
        queues.enqueue(&WatcherToHostMessage::Events {
            id: overflow_id,
            events: vec![],
        });
    }

    #[test]
    fn queue_drain_does_not_clear_active_canary_stall() {
        let mut queues = OutboundQueues::new();
        queues.set_canary_health(DeliveryHealthState::Healthy);
        assert_eq!(drain_health_states(&mut queues), vec!["healthy"]);

        queues.set_canary_health(DeliveryHealthState::Stalled);
        assert_eq!(drain_health_states(&mut queues), vec!["stalled"]);

        // Saturate and drain the outbound queue while the canary remains stalled.
        saturate_queue(&mut queues, 1, 2);
        assert_eq!(drain_health_states(&mut queues), Vec::<String>::new());
        assert!(!queues.queue_stalled);
        assert_eq!(queues.published_health, Some(DeliveryHealthState::Stalled));

        // Only when the canary recovers should healthy be published.
        queues.set_canary_health(DeliveryHealthState::Healthy);
        assert_eq!(drain_health_states(&mut queues), vec!["healthy"]);
    }

    #[test]
    fn canary_healthy_does_not_clear_active_queue_stall() {
        let mut queues = OutboundQueues::new();
        saturate_queue(&mut queues, 1, 2);
        assert!(queues.queue_stalled);

        // Canary reports healthy while outbound queue is still backpressured.
        queues.set_canary_health(DeliveryHealthState::Healthy);
        assert_eq!(queues.published_health, Some(DeliveryHealthState::Stalled));

        // Draining the queue publishes stalled first, then healthy once drained.
        assert_eq!(drain_health_states(&mut queues), vec!["stalled", "healthy"]);
        assert!(!queues.queue_stalled);
    }

    #[test]
    fn queue_drain_before_canary_ready_emits_unknown_not_healthy() {
        let mut queues = OutboundQueues::new();
        saturate_queue(&mut queues, 1, 1);

        // Single-subscription overflow drains events via retain; popping Overflow must still clear queue_stalled.
        assert_eq!(drain_health_states(&mut queues), vec!["stalled", "unknown"]);
        assert!(!queues.queue_stalled);
        assert_eq!(queues.published_health, Some(DeliveryHealthState::Unknown));

        queues.set_canary_health(DeliveryHealthState::Healthy);
        assert_eq!(drain_health_states(&mut queues), vec!["healthy"]);
    }

    #[test]
    fn watch_error_keeps_promoted_overflow_tracked_and_preserves_stalled_health() {
        let mut queues = OutboundQueues::new();
        saturate_queue(&mut queues, 1, 1);

        queues.enqueue(&WatcherToHostMessage::WatchError {
            id: 1,
            message: "watcher failed".into(),
        });

        // A late Overflow or Events before the promoted Overflow drains must be suppressed.
        queues.enqueue(&WatcherToHostMessage::Overflow { id: 1 });
        queues.enqueue(&WatcherToHostMessage::Events {
            id: 1,
            events: vec![WatcherEvent {
                kind: "update",
                path: "/tmp/late".into(),
                is_directory: None,
            }],
        });

        assert_eq!(
            drain_frame_labels(&mut queues),
            vec![
                "delivery-health:stalled",
                "overflow",
                "delivery-health:unknown",
                "watch-error"
            ]
        );
    }

    #[test]
    fn fuzz_outbound_queues_state_machine_invariants() {
        let mut queues = OutboundQueues::new();
        let mut seed: u64 = 0x9e37_79b9_7f4a_7c15;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };

        let mut expected_control_replies: usize = 0;
        let mut drained_control_replies: usize = 0;

        for step in 0..5_000 {
            let id = (next() % 6) + 1;
            match next() % 11 {
                0..=4 => {
                    queues.enqueue(&WatcherToHostMessage::Events {
                        id,
                        events: vec![WatcherEvent {
                            kind: "update",
                            path: format!("/tmp/f{step}"),
                            is_directory: None,
                        }],
                    });
                }
                5 => {
                    queues.enqueue(&WatcherToHostMessage::Overflow { id });
                }
                6 => {
                    expected_control_replies += 1;
                    queues.enqueue(&WatcherToHostMessage::Subscribed { id });
                }
                7 => {
                    expected_control_replies += 1;
                    queues.enqueue(&WatcherToHostMessage::Unsubscribed { id });
                    // Stale Overflow for unsubscribed id must be purged immediately.
                    assert!(!queues.overflow_queued.contains(&id));
                    assert!(!queues.control.iter().any(|c| c.overflow_id == Some(id)));
                }
                8 => {
                    let state = match next() % 3 {
                        0 => DeliveryHealthState::Healthy,
                        1 => DeliveryHealthState::Stalled,
                        _ => DeliveryHealthState::Unknown,
                    };
                    queues.set_canary_health(state);
                }
                9 => {
                    queues.enqueue(&WatcherToHostMessage::WatchError {
                        id,
                        message: format!("err-{step}"),
                    });
                }
                _ => {
                    if let Some(line) = queues.pop_next() {
                        let parsed: Value = serde_json::from_str(&line).expect("valid ndjson");
                        if matches!(
                            parsed.get("op").and_then(Value::as_str),
                            Some("subscribed" | "unsubscribed")
                        ) {
                            drained_control_replies += 1;
                        }
                    }
                }
            }

            // Formal invariants checked after EVERY transition:
            assert!(
                queues.events.len() <= MAX_PENDING_EVENT_BATCHES,
                "event queue exceeded cap"
            );
            assert_eq!(
                queues.published_health,
                queues.effective_health(),
                "published_health diverged from effective_health"
            );
            for ctrl in &queues.control {
                if let Some(ov_id) = ctrl.overflow_id {
                    assert!(
                        queues.overflow_queued.contains(&ov_id),
                        "dangling overflow control entry for id {ov_id}"
                    );
                }
            }
        }

        while let Some(line) = queues.pop_next() {
            let parsed: Value = serde_json::from_str(&line).expect("valid ndjson");
            if matches!(
                parsed.get("op").and_then(Value::as_str),
                Some("subscribed" | "unsubscribed")
            ) {
                drained_control_replies += 1;
            }
        }
        assert_eq!(
            drained_control_replies, expected_control_replies,
            "control replies must NEVER be dropped"
        );
        assert!(!queues.queue_stalled);
        assert!(queues.overflow_queued.is_empty());
    }

    #[test]
    fn suppressed_and_overflow_events_skip_serialization_and_unlock_mutex() {
        let emitter = NdjsonEmitter::new_for_test();
        let gen1 = emitter.begin_subscription_generation(1);
        let gen2 = emitter.begin_subscription_generation(2);
        let (lock, _) = &*emitter.inner;

        let mut serialize_calls = 0usize;
        let sample_event = |id| WatcherToHostMessage::Events {
            id,
            events: vec![WatcherEvent {
                kind: "update",
                path: "/tmp/file".into(),
                is_directory: None,
            }],
        };

        // Normal Events serialize while the queue mutex is UNLOCKED.
        for _ in 0..MAX_PENDING_EVENT_BATCHES {
            let overflowed = emitter.emit_inner_with(Some(gen1), &sample_event(1), |msg| {
                serialize_calls += 1;
                assert!(
                    lock.try_lock().is_ok(),
                    "queue mutex must not be held during Events serialization"
                );
                serialize_ndjson_line(msg)
            });
            assert!(!overflowed);
        }
        assert_eq!(serialize_calls, MAX_PENDING_EVENT_BATCHES);

        // Overflow-triggering batch skips serialization completely.
        let overflowed = emitter.emit_inner_with(Some(gen2), &sample_event(2), |_| {
            panic!("backpressure-overflowed Events batch must not be serialized");
        });
        assert!(overflowed);

        // Subsequent suppressed Events batches for an overflowed subscription skip serialization.
        let suppressed = emitter.emit_inner_with(Some(gen2), &sample_event(2), |_| {
            panic!("suppressed Events batch must not be serialized");
        });
        assert!(suppressed);

        // Explicit Overflow and DeliveryHealth frames skip serialization completely.
        let ov_res = emitter.emit_inner_with(
            Some(gen1),
            &WatcherToHostMessage::Overflow { id: 1 },
            |_| panic!("Overflow frame must not be serialized in enqueue path"),
        );
        assert!(!ov_res);
        let health_res = emitter.emit_inner_with(
            None,
            &WatcherToHostMessage::DeliveryHealth { state: "healthy" },
            |_| panic!("DeliveryHealth frame must not be serialized in enqueue path"),
        );
        assert!(!health_res);

        // Control frames also serialize outside the queue mutex.
        emitter.emit_inner_with(None, &WatcherToHostMessage::Subscribed { id: 1 }, |msg| {
            assert!(
                lock.try_lock().is_ok(),
                "queue mutex must not be held during control frame serialization"
            );
            serialize_ndjson_line(msg)
        });
    }

    #[test]
    fn concurrent_overflow_during_unlocked_serialization_drops_stale_batch() {
        let emitter = NdjsonEmitter::new_for_test();
        let gen1 = emitter.begin_subscription_generation(1);
        let (lock, _) = &*emitter.inner;

        let overflowed = emitter.emit_inner_with(
            Some(gen1),
            &WatcherToHostMessage::Events {
                id: 1,
                events: vec![WatcherEvent {
                    kind: "create",
                    path: "/tmp/race".into(),
                    is_directory: None,
                }],
            },
            |msg| {
                // While unlocked for serialization, an Overflow arrives for the same subscription.
                let mut queues = lock
                    .try_lock()
                    .expect("queue mutex must be unlocked during serialization");
                assert!(queues.enqueue_overflow(Some(gen1), 1));
                drop(queues);
                serialize_ndjson_line(msg)
            },
        );
        assert!(overflowed);

        let mut queues = lock.lock().expect("lock");
        assert!(queues.events.is_empty());
        assert_eq!(drain_frame_labels(&mut queues), vec!["overflow"]);
    }

    #[test]
    fn generation_change_during_unlocked_serialization_drops_stale_batch() {
        let emitter = NdjsonEmitter::new_for_test();
        let gen1 = emitter.begin_subscription_generation(1);
        let (lock, _) = &*emitter.inner;

        let overflowed = emitter.emit_inner_with(
            Some(gen1),
            &WatcherToHostMessage::Events {
                id: 1,
                events: vec![],
            },
            |msg| {
                // Resubscribe lands while unlocked: the old generation's batch must not leak.
                emitter.begin_subscription_generation(1);
                serialize_ndjson_line(msg)
            },
        );
        assert!(!overflowed);
        assert!(lock.lock().expect("lock").is_empty());
    }

    #[test]
    fn queue_filling_during_unlocked_serialization_still_enforces_event_cap() {
        let emitter = NdjsonEmitter::new_for_test();
        let gen1 = emitter.begin_subscription_generation(1);
        let gen2 = emitter.begin_subscription_generation(2);
        let (lock, _) = &*emitter.inner;
        let batch = |id| WatcherToHostMessage::Events { id, events: vec![] };

        let overflowed = emitter.emit_inner_with(Some(gen2), &batch(2), |msg| {
            // Another subscription fills the queue while this batch serializes unlocked.
            for _ in 0..MAX_PENDING_EVENT_BATCHES {
                assert!(!emitter.emit_for_gen(gen1, &batch(1)));
            }
            serialize_ndjson_line(msg)
        });
        assert!(overflowed);

        let mut queues = lock.lock().expect("lock");
        assert_eq!(queues.events.len(), MAX_PENDING_EVENT_BATCHES);
        assert!(queues.queue_stalled);
        assert_eq!(queues.pending_overflows, VecDeque::from([2]));
        let labels = drain_frame_labels(&mut queues);
        assert!(!queues.queue_stalled);
        assert_eq!(labels.iter().filter(|l| *l == "overflow").count(), 1);
        assert_eq!(
            labels.iter().filter(|l| *l == "events").count(),
            MAX_PENDING_EVENT_BATCHES
        );
    }
}
