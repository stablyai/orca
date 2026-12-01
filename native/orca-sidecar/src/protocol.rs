use serde::{Deserialize, Serialize};
use std::collections::{HashSet, VecDeque};
use std::io::{self, Write};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;

const MAX_PENDING_EVENT_BATCHES: usize = 32;

#[derive(Debug, Clone, Deserialize)]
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

struct ControlLine {
    line: String,
    overflow_id: Option<u64>,
}

struct OutboundQueues {
    control: VecDeque<ControlLine>,
    events: VecDeque<(u64, String)>,
    overflow_queued: HashSet<u64>,
    queue_stalled: bool,
    canary_health: Option<DeliveryHealthState>,
    published_health: Option<DeliveryHealthState>,
    closed: bool,
}

impl OutboundQueues {
    fn new() -> Self {
        Self {
            control: VecDeque::new(),
            events: VecDeque::new(),
            overflow_queued: HashSet::new(),
            queue_stalled: false,
            canary_health: None,
            published_health: None,
            closed: false,
        }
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
            if let Some(state) = next {
                if let Ok(line) = serde_json::to_string(&WatcherToHostMessage::DeliveryHealth {
                    state: state.as_str(),
                }) {
                    self.control.push_back(ControlLine {
                        line,
                        overflow_id: None,
                    });
                }
            }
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

    fn enqueue(&mut self, msg: &WatcherToHostMessage) {
        if self.closed {
            return;
        }
        if let WatcherToHostMessage::DeliveryHealth { state } = msg {
            if let Some(parsed) = DeliveryHealthState::from_str(state) {
                self.set_canary_health(parsed);
            }
            return;
        }
        let Ok(line) = serde_json::to_string(msg) else {
            return;
        };
        match msg {
            WatcherToHostMessage::Events { id, .. } => {
                if self.overflow_queued.contains(id) {
                    return;
                }
                if self.events.len() >= MAX_PENDING_EVENT_BATCHES {
                    // Collapse outbound pressure for this subscription into a single Overflow so
                    // control replies stay immediate and memory stays strictly bounded.
                    self.events.retain(|(queued_id, _)| queued_id != id);
                    if self.overflow_queued.insert(*id) {
                        if let Ok(ov) =
                            serde_json::to_string(&WatcherToHostMessage::Overflow { id: *id })
                        {
                            self.control.push_back(ControlLine {
                                line: ov,
                                overflow_id: Some(*id),
                            });
                        }
                    }
                    if !self.queue_stalled {
                        self.queue_stalled = true;
                        self.sync_delivery_health();
                    }
                } else {
                    self.events.push_back((*id, line));
                }
            }
            WatcherToHostMessage::Overflow { id } => {
                self.events.retain(|(queued_id, _)| queued_id != id);
                if self.overflow_queued.insert(*id) {
                    self.control.push_back(ControlLine {
                        line,
                        overflow_id: Some(*id),
                    });
                }
            }
            WatcherToHostMessage::Unsubscribed { id }
            | WatcherToHostMessage::WatchError { id, .. } => {
                self.events.retain(|(queued_id, _)| queued_id != id);
                self.control.retain(|ctrl| ctrl.overflow_id != Some(*id));
                self.overflow_queued.remove(id);
                self.control.push_back(ControlLine {
                    line,
                    overflow_id: None,
                });
                self.clear_queue_stall_if_drained();
            }
            _ => {
                self.control.push_back(ControlLine {
                    line,
                    overflow_id: None,
                });
            }
        }
    }

    fn pop_next(&mut self) -> Option<String> {
        // Control replies always take priority over event batches.
        if let Some(ctrl) = self.control.pop_front() {
            if let Some(id) = ctrl.overflow_id {
                self.overflow_queued.remove(&id);
                self.clear_queue_stall_if_drained();
            }
            Some(ctrl.line)
        } else if let Some((_, ev)) = self.events.pop_front() {
            self.clear_queue_stall_if_drained();
            Some(ev)
        } else {
            None
        }
    }
}

#[derive(Clone)]
pub struct NdjsonEmitter {
    inner: Arc<(Mutex<OutboundQueues>, Condvar)>,
}

impl NdjsonEmitter {
    pub fn new() -> Self {
        let inner = Arc::new((Mutex::new(OutboundQueues::new()), Condvar::new()));
        let writer_inner = inner.clone();
        let _ = thread::Builder::new()
            .name("orca-stdout".into())
            .spawn(move || run_stdout_writer(writer_inner));
        Self { inner }
    }

    pub fn emit(&self, msg: &WatcherToHostMessage) {
        let (lock, cv) = &*self.inner;
        let Ok(mut queues) = lock.lock() else {
            return;
        };
        if queues.closed {
            return;
        }
        queues.enqueue(msg);
        cv.notify_one();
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
        cv.notify_one();
    }

    pub fn is_closed(&self) -> bool {
        let (lock, _) = &*self.inner;
        lock.lock().map(|q| q.closed).unwrap_or(true)
    }

    pub fn shutdown(&self) {
        let (lock, cv) = &*self.inner;
        if let Ok(mut queues) = lock.lock() {
            queues.closed = true;
            cv.notify_one();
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
            while queues.control.is_empty() && queues.events.is_empty() {
                if queues.closed {
                    return;
                }
                queues = match cv.wait(queues) {
                    Ok(g) => g,
                    Err(_) => return,
                };
            }
            queues.pop_next()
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
            }
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn drain_health_states(queues: &mut OutboundQueues) -> Vec<String> {
        let mut states = Vec::new();
        while let Some(line) = queues.pop_next() {
            let parsed: Value = serde_json::from_str(&line).expect("valid json");
            if parsed.get("op").and_then(Value::as_str) == Some("delivery-health") {
                if let Some(state) = parsed.get("state").and_then(Value::as_str) {
                    states.push(state.to_string());
                }
            }
        }
        states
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
            match next() % 10 {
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
}
