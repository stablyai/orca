//! Mirrors `journal-sql-reader-wal-gap.ts` and the reply timing in `journal-read-snapshot-span.ts`.
use serde_json::Value;
use std::path::PathBuf;
use std::time::{Duration, Instant};

const SIZE_LIMIT_BYTES: u64 = 128 * 1024 * 1024;
const GAP_STEP: Duration = Duration::from_millis(10);
const GAP_MAX: Duration = Duration::from_secs(1);
const GAP_COOLDOWN: Duration = Duration::from_secs(10);
const SNAPSHOT_SLOW: Duration = Duration::from_secs(5);

/// Pauses briefly when the WAL is oversized so a checkpoint can find a reader gap.
pub struct WalGap {
    wal: PathBuf,
    retry_after: Option<Instant>,
}

impl WalGap {
    pub fn new(db_path: &str) -> Self {
        Self {
            wal: PathBuf::from(format!("{db_path}-wal")),
            retry_after: None,
        }
    }

    fn oversized(&self) -> bool {
        std::fs::metadata(&self.wal).is_ok_and(|file| file.len() > SIZE_LIMIT_BYTES)
    }

    pub fn wait(&mut self) {
        if !self.oversized() {
            self.retry_after = None;
            return;
        }
        let started = Instant::now();
        if self.retry_after.is_some_and(|at| started < at) {
            return;
        }
        while started.elapsed() < GAP_MAX {
            std::thread::sleep(GAP_STEP);
            if !self.oversized() {
                self.retry_after = None;
                return;
            }
        }
        self.retry_after = Some(Instant::now() + GAP_COOLDOWN);
    }
}

#[derive(Default)]
pub struct SnapshotTimer {
    operation: Option<Instant>,
    pub fork: Option<Instant>,
}

impl SnapshotTimer {
    pub fn start(&mut self, operation: &Value) {
        let kind = operation["kind"].as_str().unwrap_or("");
        self.operation = None;
        if kind == "fork-prepare" {
            self.fork = Some(Instant::now());
        } else if !(kind.starts_with("fork-")
            || kind == "conversion-release"
            || (kind == "conversion-storage"
                && operation["sessionId"].as_str().is_none_or(str::is_empty)))
        {
            self.operation = Some(Instant::now());
        }
    }

    /// Appends the slow-snapshot fields to a serialized reply object.
    pub fn attach(&mut self, bytes: &mut Vec<u8>, ends_fork: bool) {
        let (started, owner) = if let Some(started) = self.operation.take() {
            (started, "")
        } else if let Some(started) = ends_fork.then(|| self.fork.take()).flatten() {
            (started, r#","snapshotOwner":"fork-capture""#)
        } else {
            return;
        };
        let elapsed = started.elapsed();
        if elapsed >= SNAPSHOT_SLOW && bytes.pop() == Some(b'}') {
            let fields = format!(r#","snapshotMs":{}{owner}}}"#, elapsed.as_millis());
            bytes.extend_from_slice(fields.as_bytes());
        }
    }
}
