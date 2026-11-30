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

struct ControlLine {
    line: String,
    overflow_id: Option<u64>,
}

struct OutboundQueues {
    control: VecDeque<ControlLine>,
    events: VecDeque<(u64, String)>,
    overflow_queued: HashSet<u64>,
    stalled: bool,
    closed: bool,
}

#[derive(Clone)]
pub struct NdjsonEmitter {
    inner: Arc<(Mutex<OutboundQueues>, Condvar)>,
}

impl NdjsonEmitter {
    pub fn new() -> Self {
        let inner = Arc::new((
            Mutex::new(OutboundQueues {
                control: VecDeque::new(),
                events: VecDeque::new(),
                overflow_queued: HashSet::new(),
                stalled: false,
                closed: false,
            }),
            Condvar::new(),
        ));
        let writer_inner = inner.clone();
        let _ = thread::Builder::new()
            .name("orca-stdout".into())
            .spawn(move || run_stdout_writer(writer_inner));
        Self { inner }
    }

    pub fn emit(&self, msg: &WatcherToHostMessage) {
        let Ok(line) = serde_json::to_string(msg) else {
            return;
        };
        let (lock, cv) = &*self.inner;
        let Ok(mut queues) = lock.lock() else {
            return;
        };
        if queues.closed {
            return;
        }
        match msg {
            WatcherToHostMessage::Events { id, .. } => {
                if queues.overflow_queued.contains(id) {
                    return;
                }
                if queues.events.len() >= MAX_PENDING_EVENT_BATCHES {
                    // Collapse outbound pressure for this subscription into a single Overflow so
                    // control replies stay immediate and memory stays strictly bounded.
                    queues.events.retain(|(queued_id, _)| queued_id != id);
                    if queues.overflow_queued.insert(*id) {
                        if let Ok(ov) =
                            serde_json::to_string(&WatcherToHostMessage::Overflow { id: *id })
                        {
                            queues.control.push_back(ControlLine {
                                line: ov,
                                overflow_id: Some(*id),
                            });
                        }
                    }
                    if !queues.stalled {
                        queues.stalled = true;
                        if let Ok(st) = serde_json::to_string(
                            &WatcherToHostMessage::DeliveryHealth { state: "stalled" },
                        ) {
                            queues.control.push_back(ControlLine {
                                line: st,
                                overflow_id: None,
                            });
                        }
                    }
                } else {
                    queues.events.push_back((*id, line));
                }
            }
            WatcherToHostMessage::Overflow { id } => {
                queues.events.retain(|(queued_id, _)| queued_id != id);
                if queues.overflow_queued.insert(*id) {
                    queues.control.push_back(ControlLine {
                        line,
                        overflow_id: Some(*id),
                    });
                }
            }
            WatcherToHostMessage::Unsubscribed { id }
            | WatcherToHostMessage::WatchError { id, .. } => {
                queues.events.retain(|(queued_id, _)| queued_id != id);
                queues.overflow_queued.remove(id);
                queues.control.push_back(ControlLine {
                    line,
                    overflow_id: None,
                });
            }
            _ => {
                queues.control.push_back(ControlLine {
                    line,
                    overflow_id: None,
                });
            }
        }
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
            // Control replies always take priority over event batches.
            if let Some(ctrl) = queues.control.pop_front() {
                if let Some(id) = ctrl.overflow_id {
                    queues.overflow_queued.remove(&id);
                }
                Some(ctrl.line)
            } else if let Some((_, ev)) = queues.events.pop_front() {
                if queues.stalled && queues.events.is_empty() {
                    queues.stalled = false;
                    if let Ok(healthy) = serde_json::to_string(
                        &WatcherToHostMessage::DeliveryHealth { state: "healthy" },
                    ) {
                        queues.control.push_back(ControlLine {
                            line: healthy,
                            overflow_id: None,
                        });
                    }
                }
                Some(ev)
            } else {
                None
            }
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
