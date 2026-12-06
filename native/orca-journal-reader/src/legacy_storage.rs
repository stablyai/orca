use crate::ipc::ReadError;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::ffi::CString;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

static NEXT_CONN_ID: AtomicU64 = AtomicU64::new(1);

const JOURNAL_DB_SCHEMA_VERSION: i64 = 4;
const GB: f64 = (1024_u64 * 1024 * 1024) as f64;

pub struct OriginalConnection {
    pub conn: Connection,
    pub id: String,
    #[allow(dead_code)]
    pub missing: Vec<String>,
}

const RELEASED_TABLES_V3: &[&str] = &["journal_rows", "journal_sessions"];
const RELEASED_TABLES_V4: &[&str] = &[
    "journal_rows",
    "journal_sessions",
    "agent_session_records",
    "agent_session_operations",
    "agent_session_retired_claim_keys",
    "agent_session_tabs",
    "agent_session_store_meta",
];

const ADDITIVE_AND_RECORD_TABLES: &[(&str, &str)] = &[
    (
        "agent_session_records",
        "CREATE TEMP TABLE agent_session_records (session_id TEXT PRIMARY KEY, record_json TEXT NOT NULL)",
    ),
    (
        "agent_session_operations",
        "CREATE TEMP TABLE agent_session_operations (operation_key TEXT PRIMARY KEY, row_json TEXT NOT NULL)",
    ),
    (
        "agent_session_retired_claim_keys",
        "CREATE TEMP TABLE agent_session_retired_claim_keys (key_id TEXT PRIMARY KEY, retired_at INTEGER NOT NULL)",
    ),
    (
        "agent_session_tabs",
        "CREATE TEMP TABLE agent_session_tabs (tab_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, position INTEGER NOT NULL)",
    ),
    (
        "agent_session_store_meta",
        "CREATE TEMP TABLE agent_session_store_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    ),
    (
        "queued_messages",
        "CREATE TEMP TABLE queued_messages (
          session_id TEXT NOT NULL, message_id TEXT NOT NULL, position INTEGER NOT NULL,
          body_json TEXT NOT NULL, fingerprint TEXT NOT NULL, created_at INTEGER NOT NULL,
          host_instance TEXT NOT NULL, state TEXT NOT NULL, hold_reason TEXT,
          returned_reason TEXT, returned_rejection TEXT, settled_at INTEGER,
          settled_by_op TEXT, consumed_as TEXT, carried_from TEXT,
          queued_epoch TEXT, queued_sequence INTEGER, options_json TEXT,
          PRIMARY KEY (session_id, message_id)
        )",
    ),
    (
        "agent_session_command_receipts",
        "CREATE TEMP TABLE agent_session_command_receipts (
          operation_id TEXT NOT NULL, session_id TEXT NOT NULL, caller_key TEXT NOT NULL,
          method TEXT NOT NULL, fingerprint TEXT NOT NULL, status TEXT NOT NULL,
          result_json TEXT, rejection_json TEXT, accepted_at INTEGER NOT NULL,
          PRIMARY KEY (operation_id, caller_key)
        )",
    ),
    (
        "journal_outcome_generations",
        "CREATE TEMP TABLE journal_outcome_generations (generation INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, epoch TEXT NOT NULL)",
    ),
    (
        "journal_outcome_epochs",
        "CREATE TEMP TABLE journal_outcome_epochs (session_id TEXT PRIMARY KEY, epoch TEXT NOT NULL, generation INTEGER NOT NULL, format INTEGER NOT NULL, through_seq INTEGER NOT NULL, prefix_seq INTEGER NOT NULL)",
    ),
    (
        "journal_outcomes",
        "CREATE TEMP TABLE journal_outcomes (generation INTEGER NOT NULL, seq INTEGER NOT NULL, field TEXT NOT NULL, entry_key TEXT NOT NULL, format INTEGER NOT NULL, ordinal TEXT NOT NULL, value_json TEXT NOT NULL, deleted INTEGER NOT NULL, PRIMARY KEY (generation, seq, field, entry_key))",
    ),
    (
        "agent_session_attachment_claims",
        "CREATE TEMP TABLE agent_session_attachment_claims (upload_id TEXT NOT NULL, session_id TEXT NOT NULL, claimed_at INTEGER NOT NULL, PRIMARY KEY (upload_id, session_id))",
    ),
    (
        "agent_session_attachment_sweeps",
        "CREATE TEMP TABLE agent_session_attachment_sweeps (upload_id TEXT NOT NULL PRIMARY KEY, started_at INTEGER NOT NULL)",
    ),
    (
        "pr_chat_actions",
        "CREATE TEMP TABLE pr_chat_actions (chat_id TEXT NOT NULL, anchor_item_id TEXT NOT NULL, anchor_revision INTEGER NOT NULL, forge_host TEXT NOT NULL, owner TEXT NOT NULL, repo TEXT NOT NULL, number INTEGER NOT NULL, kind TEXT NOT NULL, head_sha TEXT, observed_at INTEGER NOT NULL, PRIMARY KEY (chat_id, anchor_item_id, forge_host, owner, repo, number, kind))",
    ),
    (
        "pr_check_events",
        "CREATE TEMP TABLE pr_check_events (id INTEGER PRIMARY KEY AUTOINCREMENT, pr_key TEXT NOT NULL, head_sha TEXT NOT NULL, occurrence INTEGER NOT NULL, verdict TEXT NOT NULL, completed_at INTEGER NOT NULL, observed_at INTEGER NOT NULL, is_current_head INTEGER NOT NULL, UNIQUE (pr_key, head_sha, occurrence))",
    ),
    (
        "pr_event_deliveries",
        "CREATE TEMP TABLE pr_event_deliveries (chat_id TEXT NOT NULL, event_id INTEGER NOT NULL, state TEXT NOT NULL, item_id TEXT, PRIMARY KEY (chat_id, event_id))",
    ),
    (
        "pr_pending_heads",
        "CREATE TEMP TABLE pr_pending_heads (pr_key TEXT NOT NULL, head_sha TEXT NOT NULL, first_seen_at INTEGER NOT NULL, moved_at INTEGER, expires_at INTEGER, PRIMARY KEY (pr_key, head_sha))",
    ),
    (
        "pr_pending_actions",
        "CREATE TEMP TABLE pr_pending_actions (chat_id TEXT NOT NULL, anchor_item_id TEXT NOT NULL, anchor_revision INTEGER NOT NULL, evidence_json TEXT NOT NULL, finished_at INTEGER NOT NULL, resolve_deadline_at INTEGER NOT NULL, verify_deadline_at INTEGER NOT NULL, next_attempt_at INTEGER NOT NULL, attempts INTEGER NOT NULL, PRIMARY KEY (chat_id, anchor_item_id))",
    ),
    (
        "pr_check_contexts",
        "CREATE TEMP TABLE pr_check_contexts (pr_key TEXT NOT NULL, head_sha TEXT NOT NULL, context TEXT NOT NULL, last_state TEXT, last_run_id TEXT, pending_seen INTEGER NOT NULL, PRIMARY KEY (pr_key, head_sha, context))",
    ),
];

pub fn open_original<'a>(
    slot: &'a mut Option<OriginalConnection>,
    original_path: Option<&str>,
) -> Result<Option<&'a OriginalConnection>, ReadError> {
    if slot.is_some() {
        return Ok(slot.as_ref());
    }
    let Some(path) = original_path.filter(|p| !p.is_empty() && Path::new(p).exists()) else {
        return Ok(None);
    };
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.busy_timeout(Duration::from_millis(5_000))?;
    let missing = present_current_schema(&conn)?;
    let seq = NEXT_CONN_ID.fetch_add(1, Ordering::Relaxed);
    let id = format!("rust-orig-{}-{seq}", std::process::id());
    *slot = Some(OriginalConnection { conn, id, missing });
    Ok(slot.as_ref())
}

fn present_current_schema(source: &Connection) -> Result<Vec<String>, ReadError> {
    let version: i64 = source.pragma_query_value(None, "user_version", |r| r.get(0))?;
    let required: Vec<&str> = match version {
        3 => RELEASED_TABLES_V3.to_vec(),
        4 => RELEASED_TABLES_V4.to_vec(),
        _ => Vec::new(),
    };
    let record_names: Vec<&str> = RELEASED_TABLES_V4[2..].to_vec();
    let unfilled: HashSet<&str> = if version > JOURNAL_DB_SCHEMA_VERSION {
        record_names.into_iter().collect()
    } else {
        required.iter().copied().collect()
    };

    let present: HashSet<String> = source
        .prepare("SELECT name FROM main.sqlite_schema WHERE type='table'")?
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<_>>()?;

    for (name, create_temp_sql) in ADDITIVE_AND_RECORD_TABLES {
        if !unfilled.contains(name) && !present.contains(*name) {
            source.execute_batch(create_temp_sql)?;
        }
    }
    Ok(required
        .into_iter()
        .filter(|name| !present.contains(*name))
        .map(str::to_owned)
        .collect())
}

pub fn has_table(conn: &Connection, name: &str) -> Result<bool, ReadError> {
    let found: Option<i64> = conn
        .prepare_cached("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")?
        .query_row([name], |r| r.get(0))
        .optional()?;
    Ok(found.is_some())
}

pub fn has_main_table(conn: &Connection, name: &str) -> Result<bool, ReadError> {
    let found: Option<i64> = conn
        .prepare_cached("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")?
        .query_row([name], |r| r.get(0))
        .optional()?;
    Ok(found.is_some())
}

pub fn journal_legacy_copy_source_key(copy_id: &str) -> String {
    format!("journal.legacy-copy-source:{copy_id}")
}

pub fn journal_legacy_conversion_source(
    dest: &Connection,
    session_id: &str,
) -> Result<String, ReadError> {
    let key = journal_legacy_copy_source_key(session_id);
    let val: Option<String> = dest
        .prepare_cached("SELECT value FROM agent_session_store_meta WHERE key=?")?
        .query_row([key], |r| r.get(0))
        .optional()?;
    Ok(val.unwrap_or_else(|| session_id.to_owned()))
}

pub fn journal_legacy_chat_revision(
    source: &Connection,
    session_id: &str,
) -> Result<Option<String>, ReadError> {
    let epoch: Option<String> = source
        .prepare_cached("SELECT epoch FROM journal_sessions WHERE session_id=?")?
        .query_row([session_id], |r| r.get(0))
        .optional()?;
    let Some(epoch) = epoch else {
        return Ok(None);
    };
    let tip: Option<i64> = source
        .prepare_cached(
            "SELECT seq FROM journal_rows WHERE session_id=? AND epoch=? ORDER BY seq DESC LIMIT 1",
        )?
        .query_row(params![session_id, epoch], |r| r.get(0))
        .optional()?;
    let outcomes: Option<(i64, i64)> = source
        .prepare_cached("SELECT generation,through_seq FROM journal_outcome_epochs WHERE session_id=? AND epoch=?")?
        .query_row(params![session_id, epoch], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    let arr = match outcomes {
        Some((gen_id, through_seq)) => json!([epoch, tip.unwrap_or(0), gen_id, through_seq]),
        None => json!([epoch, tip.unwrap_or(0), Value::Null, Value::Null]),
    };
    Ok(Some(arr.to_string()))
}

pub fn measure_conversion_storage(
    original_filename: &str,
    orig: Option<&OriginalConnection>,
    dest: &Connection,
    session_id: Option<&str>,
    sized_at: Option<&str>,
) -> Result<Value, ReadError> {
    let parent = Path::new(original_filename)
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let Some((free_bytes, total_bytes)) = stat_volume(parent) else {
        return Ok(Value::Null);
    };
    if session_id.is_none() || is_disk_almost_full(free_bytes, total_bytes) {
        return Ok(json!({
            "freeBytes": free_bytes,
            "totalBytes": total_bytes,
        }));
    }
    let session_id = session_id.unwrap();
    let Some(source) = orig else {
        return Ok(json!({
            "freeBytes": free_bytes,
            "totalBytes": total_bytes,
            "remainingBytes": 0,
        }));
    };
    let data_version: i64 = source
        .conn
        .pragma_query_value(None, "data_version", |r| r.get(0))?;
    let at = format!("{}:{data_version}", source.id);
    if sized_at == Some(at.as_str()) {
        return Ok(json!({
            "freeBytes": free_bytes,
            "totalBytes": total_bytes,
            "sizedAt": at,
        }));
    }
    let from = journal_legacy_conversion_source(dest, session_id)?;
    let sum = |table: &str, column: &str| -> Result<i64, ReadError> {
        if !has_main_table(&source.conn, table)? {
            return Ok(0);
        }
        let sql = format!(
            "SELECT COALESCE(SUM(octet_length({column})),0) FROM {table} WHERE session_id=?"
        );
        let n: i64 = source.conn.query_row(&sql, [&from], |r| r.get(0))?;
        Ok(n)
    };
    let remaining = sum("journal_rows", "row_json")?
        + sum("queued_messages", "body_json")?
        + outcome_bytes(&source.conn, &from)?;
    Ok(json!({
        "freeBytes": free_bytes,
        "totalBytes": total_bytes,
        "remainingBytes": remaining,
        "sizedAt": at,
    }))
}

fn stat_volume(dir: &Path) -> Option<(u64, u64)> {
    let c_path = CString::new(dir.to_string_lossy().as_bytes()).ok()?;
    // SAFETY: `libc::statfs` is a C POD struct whose fields can be safely zero-initialized before calling `statfs`.
    let mut stat: libc::statfs = unsafe { std::mem::zeroed() };
    // SAFETY: `c_path` is a valid NUL-terminated string and `stat` is a valid aligned mutable `statfs` struct.
    let rc = unsafe { libc::statfs(c_path.as_ptr(), &mut stat) };
    if rc != 0 {
        return None;
    }
    let bsize = stat.f_bsize as u64;
    Some((stat.f_bavail * bsize, stat.f_blocks * bsize))
}

fn is_disk_almost_full(free_bytes: u64, total_bytes: u64) -> bool {
    if total_bytes == 0 {
        return false;
    }
    let threshold = (10.0 * GB).min((total_bytes as f64) * 0.05);
    (free_bytes as f64) < threshold
}

fn outcome_bytes(source: &Connection, session_id: &str) -> Result<i64, ReadError> {
    if !has_main_table(source, "journal_outcome_epochs")? {
        return Ok(0);
    }
    let epoch: Option<(i64, i64)> = source
        .prepare_cached(
            "SELECT generation, through_seq FROM journal_outcome_epochs WHERE session_id=?",
        )?
        .query_row([session_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    let Some((generation, through_seq)) = epoch else {
        return Ok(0);
    };
    let mut newest = source.prepare_cached(
        "SELECT field, entry_key, octet_length(value_json)
         FROM journal_outcomes WHERE generation = ? AND (field, entry_key) > (?, ?) AND seq <= ?
         ORDER BY field, entry_key, seq DESC LIMIT 1",
    )?;
    let mut total: i64 = 0;
    let mut field = String::new();
    let mut key = String::new();
    loop {
        let row: Option<(String, String, i64)> = newest
            .query_row(params![generation, &field, &key, through_seq], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .optional()?;
        let Some((f, k, bytes)) = row else {
            return Ok(total);
        };
        total += bytes;
        field = f;
        key = k;
    }
}

pub fn is_sqlite_corruption(err: &rusqlite::Error) -> bool {
    let Some(ffi) = err.sqlite_error() else {
        return false;
    };
    let primary = ffi.extended_code & 0xff;
    primary == 11 || primary == 26
}

pub fn is_sqlite_storage_failure(err: &rusqlite::Error) -> bool {
    let Some(ffi) = err.sqlite_error() else {
        return false;
    };
    let primary = ffi.extended_code & 0xff;
    matches!(primary, 5 | 6 | 7 | 8 | 10 | 13 | 14)
}
