use serde::{Deserialize, Serialize};
use std::io::{self, Write};
use std::sync::{Arc, Mutex};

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
    DeliveryHealth { state: &'static str },
}

#[derive(Clone)]
pub struct NdjsonEmitter {
    stdout: Arc<Mutex<io::BufWriter<io::Stdout>>>,
}

impl NdjsonEmitter {
    pub fn new() -> Self {
        Self {
            stdout: Arc::new(Mutex::new(io::BufWriter::new(io::stdout()))),
        }
    }

    pub fn emit(&self, msg: &WatcherToHostMessage) {
        if let Ok(mut out) = self.stdout.lock() {
            if serde_json::to_writer(&mut *out, msg).is_ok() {
                let _ = out.write_all(b"\n");
                let _ = out.flush();
            }
        }
    }
}
