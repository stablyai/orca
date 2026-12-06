use crate::ipc::ReadError;
use crate::journal_rules::parse_json_str;
use crate::legacy_storage::{
    has_table, is_sqlite_corruption, journal_legacy_chat_revision, journal_legacy_copy_source_key,
    OriginalConnection,
};
use rusqlite::{params, types::ValueRef, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::collections::HashSet;

const CONTENT_TABLES: &[&str] = &[
    "journal_rows",
    "journal_outcome_generations",
    "journal_outcome_epochs",
    "journal_outcomes",
    "queued_messages",
];
const COPIES_TABLE: usize = CONTENT_TABLES.len() + 2; // 7
const LEGACY_QUEUE_MAX_ROWS: usize = 2048;
const LEGACY_QUEUE_MAX_BYTES: usize = 2 * 1024 * 1024;
const LEGACY_ORIGINALS_PAGE_BYTES: usize = 16 * 1024 * 1024;
const LEGACY_ORIGINAL_MAX_BYTES: usize = 48 * 1024 * 1024;

struct RetentionError {
    message: String,
    reason: Option<&'static str>,
    artifact: Option<&'static str>,
}

impl RetentionError {
    fn plain(message: &str) -> Self {
        Self {
            message: message.to_owned(),
            reason: None,
            artifact: None,
        }
    }

    fn with_reason(message: &str, reason: &'static str) -> Self {
        Self {
            message: message.to_owned(),
            reason: Some(reason),
            artifact: None,
        }
    }

    fn with_artifact(message: &str, reason: &'static str, artifact: &'static str) -> Self {
        Self {
            message: message.to_owned(),
            reason: Some(reason),
            artifact: Some(artifact),
        }
    }

    fn to_page(&self) -> Value {
        let mut page = Map::new();
        page.insert("next".to_owned(), Value::Null);
        page.insert("sessions".to_owned(), Value::Array(Vec::new()));
        page.insert("retained".to_owned(), json!(self.message));
        if let Some(r) = self.reason {
            page.insert("reason".to_owned(), json!(r));
        }
        if let Some(a) = self.artifact {
            page.insert("artifact".to_owned(), json!(a));
        }
        Value::Object(page)
    }
}

enum ProofErr {
    Retained(RetentionError),
    Fatal(ReadError),
}

type ProofOutcome<T> = Result<T, ProofErr>;

impl From<rusqlite::Error> for ProofErr {
    fn from(err: rusqlite::Error) -> Self {
        if is_sqlite_corruption(&err) {
            ProofErr::Retained(RetentionError::with_reason(
                "legacy source is corrupt",
                "source-corrupt",
            ))
        } else {
            ProofErr::Fatal(ReadError::Sqlite(err))
        }
    }
}

impl From<ReadError> for ProofErr {
    fn from(err: ReadError) -> Self {
        if let ReadError::Sqlite(ref s) = err {
            if is_sqlite_corruption(s) {
                return ProofErr::Retained(RetentionError::with_reason(
                    "legacy source is corrupt",
                    "source-corrupt",
                ));
            }
        }
        ProofErr::Fatal(err)
    }
}

pub fn legacy_proof_reply(
    orig: Result<Option<&OriginalConnection>, ReadError>,
    dest: &Connection,
    cursor: &Value,
) -> Result<Value, ReadError> {
    let page = (|| {
        let source = orig?.ok_or_else(|| {
            ProofErr::Fatal(ReadError::Message(
                "legacy source disappeared during proof".to_owned(),
            ))
        })?;
        read_proof_page(&source.conn, cursor, dest)
    })();
    match page {
        Ok(page) => Ok(json!({ "type": "legacy-proof", "page": page })),
        Err(ProofErr::Retained(ret)) => {
            Ok(json!({ "type": "legacy-proof", "page": ret.to_page() }))
        }
        Err(ProofErr::Fatal(err)) => Err(err),
    }
}

fn read_proof_page(source: &Connection, cursor: &Value, dest: &Connection) -> ProofOutcome<Value> {
    let table = cursor["table"].as_i64().unwrap_or(0).max(0) as usize;
    let after = cursor["after"].as_str();
    let epoch = cursor["epoch"].as_str();
    let check = cursor["check"].as_bool() == Some(true);

    if check || (table == 0 && after.is_none()) {
        assert_legacy_store_ready(source, dest, !check)?;
    }

    let tables: HashSet<String> = source
        .prepare("SELECT name FROM sqlite_schema WHERE type='table'")?
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<_>>()?;

    let artifact = if check || (table == 0 && after.is_none()) {
        assert_source_inventory(source, &tables)?
    } else {
        "none"
    };

    let mut page = read_source_page(source, table, after, epoch, dest, &tables)?;
    if artifact != "none" {
        if let Some(obj) = page.as_object_mut() {
            obj.insert("historical".to_owned(), json!(true));
        }
    }
    Ok(page)
}

const PROFILE_TABLE_DEFS: &[(&str, &[&str])] = &[
    ("agent_session_records", &["session_id", "record_json"]),
    ("agent_session_operations", &["operation_key", "row_json"]),
    (
        "agent_session_retired_claim_keys",
        &["key_id", "retired_at"],
    ),
    ("agent_session_tabs", &["tab_id", "session_id", "position"]),
    ("agent_session_store_meta", &["key", "value"]),
    (
        "agent_session_command_receipts",
        &[
            "operation_id",
            "session_id",
            "caller_key",
            "method",
            "fingerprint",
            "status",
            "result_json",
            "rejection_json",
            "accepted_at",
        ],
    ),
    (
        "agent_session_attachment_claims",
        &["upload_id", "session_id", "claimed_at"],
    ),
    (
        "agent_session_attachment_sweeps",
        &["upload_id", "started_at"],
    ),
    (
        "pr_chat_actions",
        &[
            "chat_id",
            "anchor_item_id",
            "anchor_revision",
            "forge_host",
            "owner",
            "repo",
            "number",
            "kind",
            "head_sha",
            "observed_at",
        ],
    ),
    (
        "pr_check_events",
        &[
            "id",
            "pr_key",
            "head_sha",
            "occurrence",
            "verdict",
            "completed_at",
            "observed_at",
            "is_current_head",
        ],
    ),
    (
        "pr_event_deliveries",
        &["chat_id", "event_id", "state", "item_id"],
    ),
    (
        "pr_pending_heads",
        &[
            "pr_key",
            "head_sha",
            "first_seen_at",
            "moved_at",
            "expires_at",
        ],
    ),
    (
        "pr_pending_actions",
        &[
            "chat_id",
            "anchor_item_id",
            "anchor_revision",
            "evidence_json",
            "finished_at",
            "resolve_deadline_at",
            "verify_deadline_at",
            "next_attempt_at",
            "attempts",
        ],
    ),
    (
        "pr_check_contexts",
        &[
            "pr_key",
            "head_sha",
            "context",
            "last_state",
            "last_run_id",
            "pending_seen",
        ],
    ),
];

fn assert_legacy_store_ready(
    source: &Connection,
    dest: &Connection,
    check_tables: bool,
) -> ProofOutcome<()> {
    let has_records = has_source_records(source)?;
    let held_sql = if has_records {
        "SELECT EXISTS(SELECT 1 FROM journal_sessions WHERE session_id=?1)
         OR EXISTS(SELECT 1 FROM agent_session_records WHERE session_id=?1)"
    } else {
        "SELECT EXISTS(SELECT 1 FROM journal_sessions WHERE session_id=?1)"
    };
    let mut held_stmt = source.prepare(held_sql)?;
    let mut meta_stmt =
        dest.prepare("SELECT key, value FROM agent_session_store_meta WHERE key>? AND key<?")?;

    for prefix in ["journal.legacy-compare:", "journal.legacy-copy-due:"] {
        let mut rows = meta_stmt.query(params![prefix, prefix_end(prefix)])?;
        while let Some(r) = rows.next()? {
            let key: String = r.get(0)?;
            let id = &key[prefix.len()..];
            let held: bool = held_stmt.query_row([id], |x| x.get(0))?;
            if held {
                return Err(ProofErr::Retained(RetentionError::plain(
                    "an older Orca chat is still being compared",
                )));
            }
        }
    }

    let fail_prefix = "journal.legacy-failed:";
    let mut rows = meta_stmt.query(params![fail_prefix, prefix_end(fail_prefix)])?;
    while let Some(r) = rows.next()? {
        let key: String = r.get(0)?;
        let val: String = r.get(1)?;
        let id = &key[fail_prefix.len()..];
        let held: bool = held_stmt.query_row([id], |x| x.get(0))?;
        let has_claims = serde_json::from_str::<Value>(&val)
            .ok()
            .and_then(|v| {
                v.get("claims")
                    .and_then(Value::as_str)
                    .map(|s| !s.is_empty())
            })
            .unwrap_or(false);
        if held || has_claims {
            return Err(ProofErr::Retained(RetentionError::with_reason(
                "an older Orca chat could not be kept in this store",
                "source-failed",
            )));
        }
    }

    if check_tables {
        for (name, required_cols) in PROFILE_TABLE_DEFS {
            let mut present = HashSet::new();
            let mut stmt = dest.prepare(&format!("PRAGMA table_info({name})"))?;
            let mut cols = stmt.query([])?;
            while let Some(c) = cols.next()? {
                present.insert(c.get::<_, String>(1)?);
            }
            if required_cols.iter().any(|c| !present.contains(*c)) {
                return Err(ProofErr::Fatal(ReadError::Message(format!(
                    "legacy proof requires complete destination table {name}"
                ))));
            }
        }
    }

    Ok(())
}

fn has_source_records(source: &Connection) -> Result<bool, ReadError> {
    let found: Option<i64> = source
        .prepare_cached(
            "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='agent_session_records'",
        )?
        .query_row([], |r| r.get(0))
        .optional()?;
    Ok(found.is_some())
}

fn source_columns_for(table: &str) -> Option<(Vec<&'static str>, bool)> {
    match table {
        "journal_sessions" => Some((vec!["session_id", "workspace_id", "epoch"], false)),
        "journal_rows" => Some((vec!["session_id", "epoch", "seq", "ts", "row_json"], false)),
        "journal_outcome_generations" => Some((vec!["generation", "session_id", "epoch"], false)),
        "journal_outcome_epochs" => Some((
            vec![
                "session_id",
                "epoch",
                "generation",
                "format",
                "through_seq",
                "prefix_seq",
            ],
            false,
        )),
        "journal_outcomes" => Some((
            vec![
                "generation",
                "seq",
                "field",
                "entry_key",
                "format",
                "ordinal",
                "value_json",
                "deleted",
            ],
            false,
        )),
        "journal_repairs" => Some((
            vec!["session_id", "epoch", "content_from", "repaired_at"],
            false,
        )),
        "journal_imports" | "journal_set_aside" => {
            Some((vec!["session_id", "epoch", "tip"], false))
        }
        "queued_messages" => Some((
            vec![
                "session_id",
                "message_id",
                "position",
                "body_json",
                "fingerprint",
                "created_at",
                "host_instance",
                "state",
                "hold_reason",
                "returned_reason",
                "returned_rejection",
                "settled_at",
                "settled_by_op",
                "consumed_as",
                "carried_from",
                "queued_epoch",
                "queued_sequence",
                "options_json",
                "source_json",
            ],
            false,
        )),
        "queued_message_pauses" => Some((
            vec!["session_id", "reason", "epoch", "sequence", "recorded_at"],
            true,
        )),
        _ => PROFILE_TABLE_DEFS
            .iter()
            .find(|(n, _)| *n == table)
            .map(|(_, cols)| (cols.to_vec(), false)),
    }
}

fn assert_source_inventory(
    source: &Connection,
    tables: &HashSet<String>,
) -> ProofOutcome<&'static str> {
    let version: i64 = source.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if version != 3 && version != 4 {
        return Err(ProofErr::Retained(RetentionError::with_reason(
            "unsupported legacy source inventory",
            "source-inventory",
        )));
    }

    let has_pauses = tables.contains("queued_message_pauses");
    let has_source_json = if tables.contains("queued_messages") {
        let mut stmt = source.prepare("PRAGMA table_info(queued_messages)")?;
        let mut cols = stmt.query([])?;
        let mut found = false;
        while let Some(c) = cols.next()? {
            if c.get::<_, String>(1)? == "source_json" {
                found = true;
                break;
            }
        }
        found
    } else {
        false
    };
    let artifact = match (has_pauses, has_source_json) {
        (true, true) => "both",
        (true, false) => "pause_table",
        (false, true) => "source_json",
        (false, false) => "none",
    };

    for table in tables {
        let quoted = format!("\"{}\"", table.replace('"', "\"\""));
        let is_retired = table == "queued_message_pauses";
        let mut stmt = source.prepare(&format!("PRAGMA table_xinfo({quoted})"))?;
        let mut cols = stmt.query([])?;
        let mut present = Vec::new();
        while let Some(c) = cols.next()? {
            let hidden: i64 = c.get(5)?;
            if hidden == 0 || is_retired {
                present.push(c.get::<_, String>(1)?);
            }
        }
        if let Some((allowed, exact_len)) = source_columns_for(table) {
            let ok = present.iter().all(|c| allowed.contains(&c.as_str()))
                && (!exact_len || present.len() == allowed.len());
            if !ok {
                return Err(ProofErr::Retained(RetentionError::with_artifact(
                    "legacy source has unaccounted columns",
                    "source-inventory",
                    artifact,
                )));
            }
        }

        let is_known_non_recovery = matches!(
            table.as_str(),
            "sqlite_sequence"
                | "journal_sessions"
                | "queued_message_pauses"
                | "journal_rows"
                | "journal_outcome_generations"
                | "journal_outcome_epochs"
                | "journal_outcomes"
                | "queued_messages"
        ) || PROFILE_TABLE_DEFS.iter().any(|(n, _)| *n == table);
        if is_known_non_recovery {
            continue;
        }

        let unaccounted_sql = if table == "journal_imports" {
            "SELECT 1 FROM journal_imports i
             WHERE EXISTS (SELECT 1 FROM journal_sessions s WHERE s.session_id=i.session_id AND s.epoch=i.epoch)
             AND NOT EXISTS (SELECT 1 FROM journal_rows r WHERE r.session_id=i.session_id AND r.epoch=i.epoch AND r.seq>=i.tip) LIMIT 1".to_owned()
        } else {
            format!("SELECT 1 FROM {quoted} LIMIT 1")
        };
        let has_unaccounted: Option<i64> = source
            .query_row(&unaccounted_sql, [], |r| r.get(0))
            .optional()?;
        if has_unaccounted.is_some() {
            return Err(ProofErr::Retained(RetentionError::with_artifact(
                "legacy source has unaccounted recovery data",
                "source-recovery",
                artifact,
            )));
        }
        if !matches!(
            table.as_str(),
            "journal_repairs" | "journal_imports" | "journal_set_aside"
        ) {
            return Err(ProofErr::Retained(RetentionError::with_artifact(
                "legacy source has an unknown table",
                "source-inventory",
                artifact,
            )));
        }
    }
    Ok(artifact)
}

fn read_source_page(
    source: &Connection,
    table: usize,
    after: Option<&str>,
    epoch: Option<&str>,
    dest: &Connection,
    tables: &HashSet<String>,
) -> ProofOutcome<Value> {
    if table >= COPIES_TABLE {
        return read_legacy_copies_proof_page(source, dest, table, after);
    }
    if table > CONTENT_TABLES.len() {
        if !tables.contains("agent_session_attachment_claims") {
            return Ok(json!({
                "next": { "table": COPIES_TABLE, "after": Value::Null },
                "sessions": [],
            }));
        }
        let claim_after = after.zip(epoch);
        let (claims, last) = read_legacy_claims_page(source, dest, claim_after)?;
        let next = match last {
            Some((u, s)) => json!({ "table": table, "after": u, "epoch": s }),
            None => json!({ "table": COPIES_TABLE, "after": Value::Null }),
        };
        return Ok(json!({
            "next": next,
            "sessions": [],
            "claims": claims,
        }));
    }
    if table > 0 {
        let tname = CONTENT_TABLES[table - 1];
        if !tables.contains(tname) {
            return Ok(json!({
                "next": { "table": table + 1, "after": Value::Null },
                "sessions": [],
            }));
        }
        return read_content_table_page(source, table, tname, after, epoch);
    }

    let sessions = read_legacy_proof_sessions(source, dest, tables, after)?;
    let next = match sessions.last() {
        Some(last) => json!({ "table": 0, "after": last["sessionId"] }),
        None => json!({ "table": 1, "after": Value::Null }),
    };
    Ok(json!({
        "next": next,
        "sessions": sessions,
    }))
}

fn read_content_table_page(
    source: &Connection,
    table_idx: usize,
    table: &str,
    after: Option<&str>,
    epoch: Option<&str>,
) -> ProofOutcome<Value> {
    struct RowKey {
        rowid: Option<i64>,
        session_id: Option<String>,
        epoch: Option<String>,
        generation: Option<i64>,
    }

    let mut rows = Vec::new();
    if table == "journal_rows" || table == "journal_outcomes" {
        if table == "journal_rows" {
            let mut first = source.prepare(
                "SELECT session_id,epoch FROM journal_rows ORDER BY session_id,epoch LIMIT 1",
            )?;
            let mut next = source.prepare(
                "SELECT session_id,epoch FROM journal_rows WHERE session_id=? AND epoch>? ORDER BY epoch LIMIT 1",
            )?;
            let mut next_chat = source.prepare(
                "SELECT session_id,epoch FROM journal_rows WHERE session_id>? ORDER BY session_id,epoch LIMIT 1",
            )?;
            let mut cur: Option<(String, String)> =
                after.and_then(|a| epoch.map(|e| (a.to_owned(), e.to_owned())));
            while rows.len() < 128 {
                let found: Option<(String, String)> = match cur {
                    None => first
                        .query_row([], |r| Ok((r.get(0)?, r.get(1)?)))
                        .optional()?,
                    Some((ref s, ref e)) => next
                        .query_row(params![s, e], |r| Ok((r.get(0)?, r.get(1)?)))
                        .optional()?
                        .or(next_chat
                            .query_row([s], |r| Ok((r.get(0)?, r.get(1)?)))
                            .optional()?),
                };
                let Some((s, e)) = found else { break };
                cur = Some((s.clone(), e.clone()));
                rows.push(RowKey {
                    rowid: None,
                    session_id: Some(s),
                    epoch: Some(e),
                    generation: None,
                });
            }
        } else {
            let mut first = source
                .prepare("SELECT generation FROM journal_outcomes ORDER BY generation LIMIT 1")?;
            let mut next = source.prepare(
                "SELECT generation FROM journal_outcomes WHERE generation>? ORDER BY generation LIMIT 1",
            )?;
            let mut cur: Option<i64> = after.and_then(|a| a.parse().ok());
            while rows.len() < 128 {
                let found: Option<i64> = match cur {
                    None => first.query_row([], |r| r.get(0)).optional()?,
                    Some(g) => next.query_row([g], |r| r.get(0)).optional()?,
                };
                let Some(g) = found else { break };
                cur = Some(g);
                rows.push(RowKey {
                    rowid: None,
                    session_id: None,
                    epoch: None,
                    generation: Some(g),
                });
            }
        }
    } else {
        let cols = if table == "queued_messages" {
            let has_qe = table_has_column(source, "queued_messages", "queued_epoch")?;
            if has_qe {
                "session_id, queued_epoch AS epoch"
            } else {
                "session_id, NULL AS epoch"
            }
        } else {
            "session_id, epoch, generation"
        };
        let where_sql = if after.is_some() { "WHERE rowid>?" } else { "" };
        let sql = format!(
            "SELECT rowid AS rowid, {cols} FROM {table} {where_sql} ORDER BY rowid LIMIT 128"
        );
        let mut stmt = source.prepare(&sql)?;
        let after_id = after.and_then(|a| a.parse::<i64>().ok());
        let mut q = match after_id {
            Some(aid) => stmt.query([aid])?,
            None => stmt.query([])?,
        };
        while let Some(r) = q.next()? {
            let rid: i64 = r.get(0)?;
            let sid: Option<String> = r.get(1)?;
            let ep: Option<String> = r.get(2)?;
            let gen_id: Option<i64> = if table == "queued_messages" {
                None
            } else {
                r.get(3)?
            };
            rows.push(RowKey {
                rowid: Some(rid),
                session_id: sid,
                epoch: ep,
                generation: gen_id,
            });
        }
    }

    let queued_cols = if table == "queued_messages" {
        let mut stmt = source.prepare("PRAGMA table_info(queued_messages)")?;
        let mut q = stmt.query([])?;
        let mut list = Vec::new();
        while let Some(c) = q.next()? {
            let name: String = c.get(1)?;
            if name != "source_json" {
                list.push(name);
            }
        }
        Some(list)
    } else {
        None
    };

    for row in &rows {
        if let Some(ref cols) = queued_cols {
            let col_list = cols
                .iter()
                .map(|c| format!("\"{}\"", c.replace('"', "\"\"")))
                .collect::<Vec<_>>()
                .join(",");
            let q_sql = format!("SELECT {col_list} FROM queued_messages WHERE rowid=?");
            let ok = validate_queued_row_query(source, &q_sql, row.rowid.unwrap_or(0))?;
            if !ok {
                return Err(ProofErr::Retained(RetentionError::with_reason(
                    "legacy source has unreadable queued text",
                    "source-queue",
                )));
            }
        }

        let (sid, ep) =
            if table == "journal_outcomes" {
                let found: Option<(String, String)> = source
                .prepare_cached(
                    "SELECT session_id,epoch FROM journal_outcome_generations WHERE generation=?",
                )?
                .query_row([row.generation.unwrap_or(0)], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
                let Some((s, e)) = found else {
                    return Err(ProofErr::Retained(RetentionError::with_reason(
                        "legacy source has an orphan outcome",
                        "source-orphan",
                    )));
                };
                (Some(s), Some(e))
            } else {
                (row.session_id.clone(), row.epoch.clone())
            };

        if table == "journal_outcomes" || table == "journal_outcome_generations" {
            let exists: Option<i64> = source
                .prepare_cached(
                    "SELECT 1 FROM journal_outcome_epochs WHERE session_id=? AND epoch=? AND generation=?",
                )?
                .query_row(
                    params![
                        sid.as_deref().unwrap_or(""),
                        ep.as_deref().unwrap_or(""),
                        row.generation.unwrap_or(0)
                    ],
                    |r| r.get(0),
                )
                .optional()?;
            if exists.is_none() {
                continue;
            }
        }

        let match_epoch = table != "queued_messages" || ep.is_some();
        let found: Option<i64> = if match_epoch {
            source
                .prepare_cached("SELECT 1 FROM journal_sessions WHERE session_id=? AND epoch=?")?
                .query_row(
                    params![sid.as_deref().unwrap_or(""), ep.as_deref().unwrap_or("")],
                    |r| r.get(0),
                )
                .optional()?
        } else {
            source
                .prepare_cached("SELECT 1 FROM journal_sessions WHERE session_id=?")?
                .query_row([sid.as_deref().unwrap_or("")], |r| r.get(0))
                .optional()?
        };
        if found.is_none() {
            return Err(ProofErr::Retained(RetentionError::with_reason(
                "legacy source has orphan content",
                "source-orphan",
            )));
        }
    }

    let next = if let Some(last) = rows.last() {
        let next_after = if table == "journal_rows" {
            last.session_id.clone().unwrap_or_default()
        } else if table == "journal_outcomes" {
            last.generation.unwrap_or(0).to_string()
        } else {
            last.rowid.unwrap_or(0).to_string()
        };
        let mut obj = Map::new();
        obj.insert("table".to_owned(), json!(table_idx));
        obj.insert("after".to_owned(), json!(next_after));
        if table == "journal_rows" {
            if let Some(ref e) = last.epoch {
                obj.insert("epoch".to_owned(), json!(e));
            }
        }
        Value::Object(obj)
    } else {
        json!({ "table": table_idx + 1, "after": Value::Null })
    };

    Ok(json!({ "next": next, "sessions": [] }))
}

fn read_legacy_proof_sessions(
    source: &Connection,
    dest: &Connection,
    tables: &HashSet<String>,
    after: Option<&str>,
) -> ProofOutcome<Vec<Value>> {
    let union = if tables.contains("agent_session_records") {
        "UNION SELECT session_id FROM agent_session_records"
    } else {
        ""
    };
    let where_sql = if after.is_some() {
        "WHERE ids.session_id>?"
    } else {
        ""
    };
    let sql = format!(
        "SELECT ids.session_id AS session_id, s.workspace_id AS workspace_id, s.epoch AS epoch
         FROM (SELECT session_id FROM journal_sessions {union}) ids
         LEFT JOIN journal_sessions s ON s.session_id=ids.session_id
         {where_sql} ORDER BY ids.session_id LIMIT 32"
    );
    let mut stmt = source.prepare(&sql)?;
    let mut rows = Vec::new();
    let mut q = match after {
        Some(a) => stmt.query([a])?,
        None => stmt.query([])?,
    };
    while let Some(r) = q.next()? {
        rows.push((
            r.get::<_, String>(0)?,
            r.get::<_, Option<String>>(1)?,
            r.get::<_, Option<String>>(2)?,
        ));
    }
    drop(q);

    let mut page = Vec::new();
    let mut bytes = 0usize;
    for (id, workspace_id, epoch) in rows {
        let session = read_legacy_proof_session(
            source,
            dest,
            tables,
            &id,
            workspace_id.as_deref(),
            epoch.as_deref(),
        )?;
        let size = session
            .get("original")
            .and_then(Value::as_object)
            .map_or(0, |o| {
                let v = o
                    .get("value")
                    .and_then(Value::as_str)
                    .map_or(0, |s| s.encode_utf16().count());
                let i = o
                    .get("identity")
                    .and_then(Value::as_str)
                    .map_or(0, |s| s.encode_utf16().count());
                (v + i) * 2
            });
        if size > LEGACY_ORIGINAL_MAX_BYTES {
            return Err(ProofErr::Retained(RetentionError::with_reason(
                "an original chat holds more waiting text than one reply can carry",
                "source-oversize",
            )));
        }
        if !page.is_empty() && bytes + size > LEGACY_ORIGINALS_PAGE_BYTES {
            break;
        }
        bytes += size;
        page.push(session);
    }
    Ok(page)
}

fn read_legacy_proof_session(
    source: &Connection,
    dest: &Connection,
    tables: &HashSet<String>,
    id: &str,
    workspace_id: Option<&str>,
    epoch: Option<&str>,
) -> ProofOutcome<Value> {
    if epoch.is_none() {
        let (convert, ready, original) = legacy_record_only_hold(source, dest, id)?;
        return Ok(build_session_obj(
            id, "", "", true, convert, ready, original,
        ));
    }
    let has_rows = source
        .prepare_cached("SELECT 1 FROM journal_rows WHERE session_id=? LIMIT 1")?
        .query_row([id], |_| Ok(()))
        .optional()?
        .is_some();
    let has_queue = tables.contains("queued_messages")
        && source
            .prepare_cached("SELECT 1 FROM queued_messages WHERE session_id=? LIMIT 1")?
            .query_row([id], |_| Ok(()))
            .optional()?
            .is_some();
    let has_epochs = tables.contains("journal_outcome_epochs")
        && source
            .prepare_cached("SELECT 1 FROM journal_outcome_epochs WHERE session_id=? LIMIT 1")?
            .query_row([id], |_| Ok(()))
            .optional()?
            .is_some();
    let empty = !has_rows && !has_queue && !has_epochs;
    let (convert, ready, original) = legacy_session_hold(source, dest, id, empty, has_queue)?;
    Ok(build_session_obj(
        id,
        workspace_id.unwrap_or(""),
        epoch.unwrap_or(""),
        empty,
        convert,
        ready,
        original,
    ))
}

fn build_session_obj(
    id: &str,
    workspace_id: &str,
    epoch: &str,
    empty: bool,
    convert: bool,
    ready: Option<bool>,
    original: Option<Value>,
) -> Value {
    let mut obj = Map::new();
    obj.insert("sessionId".to_owned(), json!(id));
    obj.insert("workspaceId".to_owned(), json!(workspace_id));
    obj.insert("epoch".to_owned(), json!(epoch));
    obj.insert("empty".to_owned(), json!(empty));
    obj.insert("convert".to_owned(), json!(convert));
    if let Some(o) = original {
        obj.insert("original".to_owned(), o);
    }
    if let Some(r) = ready {
        obj.insert("ready".to_owned(), json!(r));
    }
    Value::Object(obj)
}

fn assert_legacy_chat_settled(dest: &Connection, id: &str) -> ProofOutcome<()> {
    if read_meta(dest, &format!("journal.legacy-failed:{id}"))?.is_some() {
        return Err(ProofErr::Retained(RetentionError::with_reason(
            "an older Orca chat could not be kept in this store",
            "source-failed",
        )));
    }
    if read_meta(dest, &format!("journal.legacy-compare:{id}"))?.is_some()
        || read_meta(dest, &format!("journal.legacy-copy-due:{id}"))?.is_some()
    {
        return Err(ProofErr::Retained(RetentionError::plain(
            "an older Orca chat is still being compared",
        )));
    }
    Ok(())
}

fn legacy_session_hold(
    source: &Connection,
    dest: &Connection,
    session_id: &str,
    empty: bool,
    has_queue: bool,
) -> ProofOutcome<(bool, Option<bool>, Option<Value>)> {
    assert_legacy_chat_settled(dest, session_id)?;
    let recorded = has_table(source, "agent_session_records")?
        && source
            .prepare_cached("SELECT 1 FROM agent_session_records WHERE session_id=?")?
            .query_row([session_id], |_| Ok(()))
            .optional()?
            .is_some();
    let revision =
        journal_legacy_chat_revision(source, session_id)?.unwrap_or_else(|| "null".to_owned());
    let shown = read_meta(dest, &format!("journal.legacy-revision:{session_id}"))?;
    let (here_recorded, here_epoch, here_cataloged): (bool, Option<String>, bool) = dest
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM agent_session_records WHERE session_id=?1),
           (SELECT epoch FROM journal_chat_state WHERE session_id=?1),
           EXISTS(SELECT 1 FROM journal_chat_state WHERE session_id=?1)",
            [session_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
    let converted = here_epoch.is_some();
    let queue_differs = if converted && has_queue {
        assert_legacy_queue_bounded(source, session_id, 0, true)?;
        !queue_held(source, dest, session_id)?
    } else {
        false
    };
    if !recorded {
        if converted && shown.is_some() && shown.as_deref() != Some(revision.as_str()) {
            return Err(ProofErr::Retained(RetentionError::with_reason(
                "an original chat without a record has history this store lacks",
                "source-history",
            )));
        }
        let orig = if queue_differs {
            Some(original_version(source, session_id, true)?)
        } else {
            None
        };
        return Ok((true, Some(converted), orig));
    }
    if !here_recorded && !here_cataloged {
        if shown.as_deref() == Some(revision.as_str()) || empty {
            let orig = Some(original_version(source, session_id, true)?);
            return Ok((false, None, orig));
        }
        return Err(ProofErr::Retained(RetentionError::plain(
            "an original chat is not in this store yet",
        )));
    }
    if shown.as_deref() != Some(revision.as_str()) {
        return Err(ProofErr::Retained(RetentionError::plain(
            "older Orca writes to a chat are not absorbed yet",
        )));
    }
    let orig = if queue_differs || person_edits_differ(source, dest, session_id)? {
        Some(original_version(source, session_id, queue_differs)?)
    } else {
        None
    };
    Ok((true, Some(converted), orig))
}

fn legacy_record_only_hold(
    source: &Connection,
    dest: &Connection,
    session_id: &str,
) -> ProofOutcome<(bool, Option<bool>, Option<Value>)> {
    assert_legacy_chat_settled(dest, session_id)?;
    let recorded = dest
        .prepare_cached("SELECT 1 FROM agent_session_records WHERE session_id=?")?
        .query_row([session_id], |_| Ok(()))
        .optional()?
        .is_some();
    let orig = if !recorded || person_edits_differ(source, dest, session_id)? {
        Some(original_version(source, session_id, !recorded)?)
    } else {
        None
    };
    Ok((false, None, orig))
}

fn queue_held(source: &Connection, dest: &Connection, session_id: &str) -> Result<bool, ReadError> {
    let mut epochs = Vec::new();
    let mut cur: Option<String> = dest
        .prepare_cached(
            "SELECT epoch FROM journal_queue_cards WHERE session_id=? ORDER BY epoch LIMIT 1",
        )?
        .query_row([session_id], |r| r.get(0))
        .optional()?;
    let mut next_ep = dest.prepare_cached(
        "SELECT epoch FROM journal_queue_cards WHERE session_id=? AND epoch>? ORDER BY epoch LIMIT 1",
    )?;
    while let Some(ep) = cur {
        cur = next_ep
            .query_row(params![session_id, &ep], |r| r.get(0))
            .optional()?;
        epochs.push(ep);
    }
    let mut card_stmt = dest.prepare_cached(
        "SELECT payload_json FROM journal_queue_cards WHERE session_id=? AND epoch=? AND message_id=?",
    )?;
    let mut col_names = Vec::new();
    {
        let mut ti = source.prepare("PRAGMA table_info(queued_messages)")?;
        let mut cols = ti.query([])?;
        while let Some(c) = cols.next()? {
            col_names.push(c.get::<_, String>(1)?);
        }
    }
    let mut q_stmt = source.prepare(
        "SELECT * FROM queued_messages WHERE session_id=? AND state IN ('waiting','returned')",
    )?;
    let mut q_rows = q_stmt.query([session_id])?;
    let mut count = 0usize;
    while let Some(r) = q_rows.next()? {
        count += 1;
        if count > LEGACY_QUEUE_MAX_ROWS {
            return Err(ReadError::Message(
                "an original chat holds more waiting text than this store keeps".to_owned(),
            ));
        }
        let Some(parsed) = parse_queued_message_row_from_sql(r, &col_names)? else {
            return Ok(false);
        };
        if !matches!(parsed.state.as_str(), "waiting" | "returned") {
            return Ok(false);
        }
        let mut matched = false;
        for ep in &epochs {
            let payload: Option<String> = card_stmt
                .query_row(params![session_id, ep, &parsed.message_id], |c| c.get(0))
                .optional()?;
            if let Some(p) = payload {
                if let Ok(card) = serde_json::from_str::<Value>(&p) {
                    if card.is_object()
                        && card.get("body") == Some(&parsed.body)
                        && card.get("options").filter(|v| !v.is_null()) == parsed.options.as_ref()
                    {
                        matched = true;
                        break;
                    }
                }
            }
        }
        if !matched {
            return Ok(false);
        }
    }
    Ok(true)
}

const PERSON_EDITS_SQL: &str = "CASE WHEN json_valid(record_json) THEN json_array(
  CASE WHEN json_extract(record_json,'$.conversationNameSource')='user'
    THEN json_extract(record_json,'$.conversationName') END,
  json_extract(record_json,'$.options'),
  json_extract(record_json,'$.permissionMode')) END";

fn person_edits_differ(
    source: &Connection,
    dest: &Connection,
    session_id: &str,
) -> Result<bool, ReadError> {
    if !has_table(source, "agent_session_records")? {
        return Ok(false);
    }
    let read = |conn: &Connection| -> Result<Option<String>, ReadError> {
        let sql =
            format!("SELECT {PERSON_EDITS_SQL} FROM agent_session_records WHERE session_id=?");
        Ok(conn
            .query_row(&sql, [session_id], |r| r.get(0))
            .optional()?)
    };
    let original = read(source)?;
    let Some(orig) = original else {
        return Ok(false);
    };
    Ok(read(dest)?.as_deref() != Some(orig.as_str()))
}

const QUEUED_TEXT_COLUMNS: &[&str] = &[
    "message_id",
    "body_json",
    "fingerprint",
    "host_instance",
    "state",
    "hold_reason",
    "returned_reason",
    "returned_rejection",
    "settled_by_op",
    "consumed_as",
    "carried_from",
    "queued_epoch",
    "options_json",
    "source_json",
];

fn assert_legacy_queue_bounded(
    source: &Connection,
    session_id: &str,
    record_bytes: usize,
    queue: bool,
) -> ProofOutcome<()> {
    if record_bytes > LEGACY_QUEUE_MAX_BYTES {
        return Err(ProofErr::Retained(RetentionError::with_reason(
            "an original chat holds more waiting text than this store keeps",
            "source-oversize",
        )));
    }
    if !queue || !has_table(source, "queued_messages")? {
        return Ok(());
    }
    let mut present = HashSet::new();
    let mut stmt = source.prepare("PRAGMA table_info(queued_messages)")?;
    let mut cols = stmt.query([])?;
    while let Some(c) = cols.next()? {
        present.insert(c.get::<_, String>(1)?);
    }
    let exprs: Vec<String> = QUEUED_TEXT_COLUMNS
        .iter()
        .filter(|c| present.contains(**c))
        .map(|c| format!("COALESCE(length(CAST({c} AS BLOB)),0)"))
        .collect();
    let sum_expr = if exprs.is_empty() {
        "0".to_owned()
    } else {
        exprs.join("+")
    };
    let sql = format!(
        "SELECT COUNT(*) AS rows, COALESCE(SUM({sum_expr}),0) AS bytes
         FROM (SELECT * FROM queued_messages WHERE session_id=? AND state IN ('waiting','returned') LIMIT ?)"
    );
    let (rows, bytes): (i64, i64) = source.query_row(
        &sql,
        params![session_id, (LEGACY_QUEUE_MAX_ROWS + 1) as i64],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if (rows as usize) > LEGACY_QUEUE_MAX_ROWS
        || record_bytes + (bytes.max(0) as usize) > LEGACY_QUEUE_MAX_BYTES
    {
        return Err(ProofErr::Retained(RetentionError::with_reason(
            "an original chat holds more waiting text than this store keeps",
            "source-oversize",
        )));
    }
    Ok(())
}

fn original_version(
    source: &Connection,
    session_id: &str,
    with_queue: bool,
) -> ProofOutcome<Value> {
    let record_bytes: usize = source
        .query_row(
            "SELECT length(CAST(record_json AS BLOB)) FROM agent_session_records WHERE session_id=?",
            [session_id],
            |r| r.get::<_, Option<i64>>(0),
        )
        .optional()?
        .flatten()
        .unwrap_or(0)
        .max(0) as usize;
    let queue = with_queue && has_table(source, "queued_messages")?;
    assert_legacy_queue_bounded(source, session_id, record_bytes, queue)?;

    let row_sql = format!(
        "SELECT record_json, {PERSON_EDITS_SQL} FROM agent_session_records WHERE session_id=?"
    );
    let rec: Option<(String, Option<String>)> = source
        .query_row(&row_sql, [session_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    let (record_json, edits) = match rec {
        Some((rj, ed)) => (Some(rj), ed),
        None => (None, None),
    };

    let mut queued = Vec::new();
    let mut bytes = record_bytes;
    if queue {
        let mut stmt = source.prepare(
            "SELECT * FROM queued_messages WHERE session_id=? AND state IN ('waiting','returned') ORDER BY position, message_id",
        )?;
        let col_names: Vec<String> = stmt.column_names().map(|s| s.to_owned()).collect();
        let mut q = stmt.query([session_id])?;
        while let Some(r) = q.next()? {
            let mut obj = Map::new();
            for (idx, name) in col_names.iter().enumerate() {
                let v = match r.get_ref(idx)? {
                    ValueRef::Null => Value::Null,
                    ValueRef::Integer(i) => json!(i),
                    ValueRef::Real(f) => json!(f),
                    ValueRef::Text(b) => json!(String::from_utf8_lossy(b)),
                    ValueRef::Blob(b) => json!(b),
                };
                if QUEUED_TEXT_COLUMNS.contains(&name.as_str()) {
                    if let Some(s) = v.as_str() {
                        bytes += s.len();
                    }
                }
                obj.insert(name.clone(), v);
            }
            if queued.len() >= LEGACY_QUEUE_MAX_ROWS || bytes > LEGACY_QUEUE_MAX_BYTES {
                return Err(ProofErr::Retained(RetentionError::with_reason(
                    "an original chat holds more waiting text than this store keeps",
                    "source-oversize",
                )));
            }
            queued.push(Value::Object(obj));
        }
    }

    let rec_val = record_json
        .as_deref()
        .map(|s| json!(s))
        .unwrap_or(Value::Null);
    let val_str = json!({
        "version": 1,
        "record": rec_val,
        "queued": queued,
    })
    .to_string();
    let id_head = match edits.or(record_json) {
        Some(s) => Value::String(s),
        None => Value::Null,
    };
    let q_ident: Vec<Value> = queued
        .iter()
        .map(|m| json!([m["message_id"], m["body_json"], m["options_json"]]))
        .collect();
    let identity_str = json!([id_head, q_ident]).to_string();
    Ok(json!({
        "value": val_str,
        "identity": identity_str,
    }))
}

type ClaimsPage = (Vec<Value>, Option<(String, String)>);

fn read_legacy_claims_page(
    source: &Connection,
    dest: &Connection,
    after: Option<(&str, &str)>,
) -> Result<ClaimsPage, ReadError> {
    let where_sql = if after.is_some() {
        "WHERE (upload_id,session_id)>(?,?)"
    } else {
        ""
    };
    let sql = format!(
        "SELECT upload_id,session_id,claimed_at FROM agent_session_attachment_claims
         {where_sql} ORDER BY upload_id,session_id LIMIT 128"
    );
    let mut stmt = source.prepare(&sql)?;
    let rows: Vec<(String, String, i64)> = match after {
        Some((u, s)) => stmt
            .query_map(params![u, s], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?,
        None => stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?,
    };
    let mut kept = dest.prepare_cached("SELECT 1 FROM agent_session_records WHERE session_id=?")?;
    let mut held = dest.prepare_cached(
        "SELECT 1 FROM agent_session_attachment_claims WHERE upload_id=? AND session_id=?",
    )?;
    let mut claims = Vec::new();
    for (uid, sid, cat) in &rows {
        let is_kept = kept.query_row([sid], |_| Ok(())).optional()?.is_some();
        let is_held = held
            .query_row(params![uid, sid], |_| Ok(()))
            .optional()?
            .is_some();
        if is_kept && !is_held {
            claims.push(json!({ "uploadId": uid, "sessionId": sid, "claimedAt": cat }));
        }
    }
    let last = rows.last().map(|(u, s, _)| (u.clone(), s.clone()));
    Ok((claims, last))
}

fn read_legacy_copies_proof_page(
    source: &Connection,
    dest: &Connection,
    table: usize,
    after: Option<&str>,
) -> ProofOutcome<Value> {
    if table != COPIES_TABLE {
        let mut cur: Option<String> = None;
        loop {
            let (copies, last) = read_pending_copies(source, dest, cur.as_deref())?;
            if !copies.is_empty() {
                return Err(ProofErr::Retained(RetentionError::plain(
                    "a copy of an older Orca chat has not converted yet",
                )));
            }
            let Some(next) = last else {
                return Ok(json!({ "next": Value::Null, "sessions": [] }));
            };
            cur = Some(next);
        }
    }
    let (copies, last) = read_pending_copies(source, dest, after)?;
    let next = match last {
        None => json!({ "table": COPIES_TABLE + 1, "after": Value::Null }),
        Some(l) => json!({ "table": COPIES_TABLE, "after": l }),
    };
    Ok(json!({
        "next": next,
        "sessions": [],
        "copies": copies,
    }))
}

fn read_pending_copies(
    source: &Connection,
    dest: &Connection,
    after: Option<&str>,
) -> ProofOutcome<(Vec<String>, Option<String>)> {
    let prefix = journal_legacy_copy_source_key("");
    let start = format!("{prefix}{}", after.unwrap_or(""));
    let end = prefix_end(&prefix);
    let mut stmt = dest.prepare_cached(
        "SELECT key,value FROM agent_session_store_meta WHERE key>? AND key<? ORDER BY key LIMIT 32",
    )?;
    let rows: Vec<(String, String)> = stmt
        .query_map(params![start, end], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut held = source.prepare_cached("SELECT 1 FROM journal_sessions WHERE session_id=?")?;
    let mut copies = Vec::new();
    for (key, val) in &rows {
        let copy = &key[prefix.len()..];
        let is_held = held.query_row([val], |_| Ok(())).optional()?.is_some();
        if !is_held {
            continue;
        }
        if read_meta(dest, &format!("journal.legacy-failed:{copy}"))?.is_some() {
            return Err(ProofErr::Retained(RetentionError::with_reason(
                "a copy of an older Orca chat could not be converted",
                "source-failed",
            )));
        }
        copies.push(copy.to_owned());
    }
    let last = rows.last().map(|(k, _)| k[prefix.len()..].to_owned());
    Ok((copies, last))
}

fn prefix_end(prefix: &str) -> String {
    let mut chars: Vec<char> = prefix.chars().collect();
    if let Some(last) = chars.last_mut() {
        let next = char::from_u32((*last as u32) + 1).unwrap_or(char::MAX);
        *last = next;
    }
    chars.into_iter().collect()
}

fn read_meta(conn: &Connection, key: &str) -> Result<Option<String>, ReadError> {
    Ok(conn
        .prepare_cached("SELECT value FROM agent_session_store_meta WHERE key=?")?
        .query_row([key], |r| r.get(0))
        .optional()?)
}

fn table_has_column(conn: &Connection, table: &str, col: &str) -> Result<bool, ReadError> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let mut q = stmt.query([])?;
    while let Some(c) = q.next()? {
        if c.get::<_, String>(1)? == col {
            return Ok(true);
        }
    }
    Ok(false)
}

pub struct ParsedQueuedMessageRow {
    pub message_id: String,
    pub position: i64,
    pub body: Value,
    pub fingerprint: String,
    pub state: String,
    pub hold_reason: Option<String>,
    pub returned_reason: Option<String>,
    pub returned_rejection: Option<Value>,
    pub consumed_as: Option<String>,
    pub queued_at: Option<Value>,
    pub options: Option<Value>,
}

fn validate_queued_row_query(conn: &Connection, sql: &str, rowid: i64) -> Result<bool, ReadError> {
    let mut stmt = conn.prepare(sql)?;
    let col_names: Vec<String> = stmt.column_names().map(|s| s.to_owned()).collect();
    let mut rows = stmt.query([rowid])?;
    let Some(r) = rows.next()? else {
        return Ok(false);
    };
    Ok(parse_queued_message_row_from_sql(r, &col_names)?.is_some())
}

pub fn parse_queued_message_row_from_sql(
    row: &rusqlite::Row<'_>,
    col_names: &[String],
) -> Result<Option<ParsedQueuedMessageRow>, ReadError> {
    let idx = |name: &str| col_names.iter().position(|c| c == name);
    let str_col = |name: &str| -> Option<String> {
        idx(name).and_then(|i| row.get::<_, Option<String>>(i).ok().flatten())
    };
    let i64_col = |name: &str| -> Option<i64> {
        idx(name).and_then(|i| row.get::<_, Option<i64>>(i).ok().flatten())
    };

    let Some(message_id) = str_col("message_id") else {
        return Ok(None);
    };
    let Some(position) = i64_col("position") else {
        return Ok(None);
    };
    let Some(body_raw) = str_col("body_json") else {
        return Ok(None);
    };
    let Some(fingerprint) = str_col("fingerprint") else {
        return Ok(None);
    };
    let Some(state) = str_col("state") else {
        return Ok(None);
    };
    if !matches!(
        state.as_str(),
        "waiting" | "dispatched" | "returned" | "withdrawn"
    ) {
        return Ok(None);
    }
    let Ok(body) = parse_json_str(&body_raw) else {
        return Ok(None);
    };
    if body["kind"].as_str() != Some("message")
        || body["role"].as_str() != Some("user")
        || !body["blocks"].is_array()
    {
        return Ok(None);
    }
    let hold_reason = str_col("hold_reason").filter(|r| !matches!(r.as_str(), "kept" | "stopped"));
    let returned_reason = str_col("returned_reason");
    let returned_rejection = str_col("returned_rejection")
        .and_then(|raw| parse_json_str(&raw).ok())
        .filter(|v| v.is_object() && v["kind"].is_string());
    let consumed_as = str_col("consumed_as");
    let queued_at = match (str_col("queued_epoch"), i64_col("queued_sequence")) {
        (Some(ep), Some(seq)) => Some(json!({ "epoch": ep, "sequence": seq })),
        _ => None,
    };
    let options = str_col("options_json").and_then(|raw| parse_execution_options(&raw));

    Ok(Some(ParsedQueuedMessageRow {
        message_id,
        position,
        body,
        fingerprint,
        state,
        hold_reason,
        returned_reason,
        returned_rejection,
        consumed_as,
        queued_at,
        options,
    }))
}

fn parse_execution_options(raw: &str) -> Option<Value> {
    let v: Value = serde_json::from_str(raw).ok()?;
    let obj = v.as_object()?;
    let mut clean = Map::new();
    let bounded = |k: &str, max: usize| -> Option<Option<String>> {
        match obj.get(k) {
            None => Some(None),
            Some(Value::String(s)) if !s.is_empty() && s.len() <= max => Some(Some(s.clone())),
            _ => None,
        }
    };
    if let Some(s) = bounded("model", 256)? {
        clean.insert("model".to_owned(), Value::String(s));
    }
    if let Some(s) = bounded("effort", 64)? {
        clean.insert("effort".to_owned(), Value::String(s));
    }
    if let Some(s) = bounded("personality", 64)? {
        clean.insert("personality".to_owned(), Value::String(s));
    }
    if let Some(fm) = obj.get("fastMode") {
        let s = fm.as_str()?;
        if s != "true" && s != "false" {
            return None;
        }
        clean.insert("fastMode".to_owned(), json!(s));
    }
    if let Some(s) = bounded("serviceTier", 64)? {
        clean.insert("serviceTier".to_owned(), Value::String(s));
    }
    if let Some(im) = obj.get("interactionMode") {
        let s = im.as_str()?;
        if s != "default" && s != "plan" {
            return None;
        }
        clean.insert("interactionMode".to_owned(), json!(s));
    }
    Some(Value::Object(clean))
}
