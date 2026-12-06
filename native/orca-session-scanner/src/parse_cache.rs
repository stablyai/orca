use crate::claude_transcript::Transcript;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rows(
  path TEXT PRIMARY KEY, mtime_ms REAL NOT NULL, size_bytes INTEGER, platform TEXT NOT NULL,
  sidecar TEXT, session TEXT NOT NULL, skipped_records TEXT NOT NULL, seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rows_seen_at ON rows(seen_at);
INSERT INTO meta VALUES ('schema_version','10') ON CONFLICT(key) DO NOTHING;
";

pub struct ParseCache(Connection);

impl ParseCache {
    pub fn configure(config: &Value) -> Option<Self> {
        let path = Path::new(config["filePath"].as_str()?);
        let directory = path.parent().filter(|path| !path.as_os_str().is_empty())?;
        let path = directory.join("session-parse-cache.v10.sqlite");
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(directory)
            .ok()?;
        OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .open(&path)
            .ok()?;
        let db = Connection::open(&path).ok()?;
        db.busy_timeout(Duration::from_millis(50)).ok()?;
        db.execute_batch("PRAGMA page_size=8192; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-512;").ok()?;
        db.execute_batch(SCHEMA).ok()?;
        let version: String = db
            .query_row(
                "SELECT value FROM meta WHERE key='schema_version'",
                [],
                |row| row.get(0),
            )
            .ok()?;
        (version == "10").then_some(Self(db))
    }

    pub fn get(&self, file: &Transcript, size: u64) -> Option<Value> {
        let cached: String = self.0.query_row(
            "SELECT session FROM rows WHERE path=?1 AND size_bytes=?2 AND mtime_ms=?3 AND platform=?4 AND sidecar IS NULL AND skipped_records='[]'",
            params![file.path.to_str()?, size as i64, file.modified_ms(), platform()],
            |row| row.get(0),
        ).optional().ok()??;
        let session: Value = serde_json::from_str(&cached).ok()?;
        (session["agent"] == "claude"
            && session["filePath"].as_str() == file.path.to_str()
            && session["sessionId"].is_string()
            && session["title"].is_string()
            && session["messageCount"].is_number()
            && session["previewMessages"].is_array())
        .then_some(session)
    }

    pub fn put(&self, file: &Transcript, size: u64, session: &Value) {
        let Some(path) = file.path.to_str() else {
            return;
        };
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64;
        let _ = self.0.execute(
            "INSERT INTO rows VALUES(?1,?2,?3,?4,NULL,?5,'[]',?6)
             ON CONFLICT(path) DO UPDATE SET mtime_ms=excluded.mtime_ms, size_bytes=excluded.size_bytes,
               platform=excluded.platform, sidecar=NULL, session=excluded.session,
               skipped_records='[]', seen_at=excluded.seen_at",
            params![path, file.modified_ms(), size as i64, platform(), session.to_string(), now],
        );
    }

    pub fn invalidate(&self, path: &str) {
        let _ = self.0.execute("DELETE FROM rows WHERE path=?1", [path]);
    }
}

fn platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else {
        std::env::consts::OS
    }
}
