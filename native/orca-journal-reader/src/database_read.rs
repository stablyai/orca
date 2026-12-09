use crate::connector_replies;
use crate::ipc::ReadError;
use crate::pr_watch;
use crate::receipt;
use crate::rewind_checkpoints;
use rusqlite::{params, types::ValueRef, Connection, OptionalExtension, Row};
use serde_json::{json, Value};

const UNFAILED_COPY: &str = "NOT EXISTS (SELECT 1 FROM agent_session_store_meta f \
  WHERE f.key='journal.legacy-failed:'||c.session_id \
    AND EXISTS (SELECT 1 FROM agent_session_store_meta m \
      WHERE m.key='journal.legacy-copy-source:'||c.session_id))";

const JOURNAL_LEGACY_COMPARE: &str = "journal.legacy-compare:";
const JOURNAL_LEGACY_COMPARE_END: &str = "journal.legacy-compare;";
const JOURNAL_LEGACY_SOURCE_RECEIPT: &str = "journal.legacy-source-copy.v1";
const JOURNAL_LEGACY_REVISIONS_KEPT: &str = "journal.legacy-revisions-kept.v1";
const FORGOTTEN_CHAT_KEY: &str = "journal.forgotten-chat:";
const FORGOTTEN_CHAT_KEY_END: &str = "journal.forgotten-chat;";
const DELETED_CHAT_KEY: &str = "chat.deleted:";
const DELETED_CHAT_KEY_END: &str = "chat.deleted;";

pub fn read_database(conn: &Connection, operation: &Value) -> Result<Value, ReadError> {
    let kind = operation["kind"].as_str().unwrap_or("");
    if kind.is_empty() {
        return Err(ReadError::Unsupported);
    }

    conn.execute_batch("BEGIN")?;
    match read_in_tx(conn, kind, operation) {
        Ok(value) => {
            conn.execute_batch("COMMIT")?;
            Ok(value)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(err)
        }
    }
}

fn read_in_tx(conn: &Connection, kind: &str, operation: &Value) -> Result<Value, ReadError> {
    match kind {
        "stored-output-prepare-oversized" => {
            crate::stored_output::prepare(conn, req_i64(operation, "rowid")?)
        }
        "pr-watch" => {
            let value = pr_watch::read_pr_watch(conn, &operation["operation"])?;
            Ok(json!({ "kind": "pr-watch", "value": value }))
        }
        "rewind-checkpoints" => {
            let value = rewind_checkpoints::read_rewind_checkpoints(conn, &operation["operation"])?;
            Ok(json!({ "kind": "rewind-checkpoints", "value": value }))
        }
        "receipt" => {
            let receipt_val = receipt::read_command_receipt(
                conn,
                &operation["scope"],
                &operation["operationId"],
            )?;
            Ok(json!({ "kind": "receipt", "receipt": receipt_val }))
        }
        "connector-replies" => {
            let session_id = operation["sessionId"].as_str();
            let rows = connector_replies::read_connector_replies(conn, session_id)?;
            Ok(json!({ "kind": "connector-replies", "rows": rows }))
        }
        "connector-reply-unsent" => {
            let session_id = req_str(operation, "sessionId")?;
            let source = req_str(&operation["conversation"], "source")?;
            let external_id = req_str(&operation["conversation"], "externalId")?;
            let turn_started_at = req_i64(operation, "turnStartedAt")?;
            let unsent = connector_replies::has_unsent_connector_reply(
                conn,
                session_id,
                source,
                external_id,
                turn_started_at,
            )?;
            Ok(json!({ "kind": "connector-reply-unsent", "unsent": unsent }))
        }
        "connector-replies-owed" => {
            let account = req_str(operation, "account")?;
            let after = operation["after"].as_str();
            let limit = req_i64(operation, "limit")?;
            let rows = connector_replies::read_owed_connector_replies(conn, account, after, limit)?;
            Ok(json!({ "kind": "connector-replies", "rows": rows }))
        }
        "epoch" => {
            let session_id = req_str(operation, "sessionId")?;
            let epoch: Option<String> = conn
                .query_row(
                    "SELECT epoch FROM journal_chat_state WHERE session_id=? AND epoch IS NOT NULL",
                    [session_id],
                    row_string_0,
                )
                .optional()?
                .flatten();
            Ok(json!({ "kind": "epoch", "epoch": epoch }))
        }
        "legacy-compares" => {
            let after = operation["after"].as_str().unwrap_or("");
            let start = format!("{JOURNAL_LEGACY_COMPARE}{after}");
            let mut stmt = conn.prepare_cached(
                "SELECT key,value FROM agent_session_store_meta WHERE key>? AND key<? ORDER BY key LIMIT 16",
            )?;
            let compares: Vec<Value> = stmt
                .query_map(params![start, JOURNAL_LEGACY_COMPARE_END], |row| {
                    let key = value_to_string(row.get_ref(0)?);
                    let value = value_to_string(row.get_ref(1)?);
                    Ok(json!({
                        "sessionId": key.get(JOURNAL_LEGACY_COMPARE.len()..).unwrap_or(""),
                        "revision": value,
                    }))
                })?
                .collect::<Result<_, _>>()?;
            Ok(json!({ "kind": "legacy-compares", "compares": compares }))
        }
        "legacy-absorbed" => {
            let receipt = read_meta(conn, JOURNAL_LEGACY_SOURCE_RECEIPT)?;
            let kept = read_meta(conn, JOURNAL_LEGACY_REVISIONS_KEPT)?.is_some();
            Ok(json!({ "kind": "legacy-absorbed", "receipt": receipt, "kept": kept }))
        }
        "sessions" => {
            let after = operation["after"].as_str();
            let session_ids = if let Some(after_id) = after {
                let sql = format!(
                    "SELECT session_id FROM journal_chat_state c WHERE session_id>? AND {UNFAILED_COPY} ORDER BY session_id LIMIT 32"
                );
                let mut stmt = conn.prepare_cached(&sql)?;
                let rows = stmt
                    .query_map([after_id], |row| Ok(value_to_string(row.get_ref(0)?)))?
                    .collect::<Result<Vec<_>, _>>()?;
                rows
            } else {
                let sql = format!(
                    "SELECT session_id FROM journal_chat_state c WHERE {UNFAILED_COPY} ORDER BY session_id LIMIT 32"
                );
                let mut stmt = conn.prepare_cached(&sql)?;
                let rows = stmt
                    .query_map([], |row| Ok(value_to_string(row.get_ref(0)?)))?
                    .collect::<Result<Vec<_>, _>>()?;
                rows
            };
            Ok(json!({ "kind": "sessions", "sessionIds": session_ids }))
        }
        "retired-heads" => {
            let through: Option<String> = match operation["through"].as_str() {
                Some(t) => Some(t.to_string()),
                None => conn
                    .query_row(
                        "SELECT max(session_id) AS through FROM journal_retire_pending",
                        [],
                        row_string_0,
                    )
                    .optional()?
                    .flatten(),
            };
            let Some(through_id) = through else {
                return Ok(json!({ "kind": "retired-heads", "heads": [], "through": Value::Null }));
            };
            let after = operation["after"].as_str();
            let heads: Vec<Value> = if let Some(after_id) = after {
                let mut stmt = conn.prepare_cached(
                    "SELECT pending.session_id,pending.generation,head.epoch FROM journal_retire_pending AS pending \
                     LEFT JOIN journal_chat_state AS head ON head.session_id=pending.session_id \
                     WHERE pending.session_id>? AND pending.session_id<=? ORDER BY pending.session_id LIMIT 16",
                )?;
                let rows = stmt
                    .query_map(params![after_id, &through_id], map_retired_head)?
                    .collect::<Result<Vec<_>, _>>()?;
                rows
            } else {
                let mut stmt = conn.prepare_cached(
                    "SELECT pending.session_id,pending.generation,head.epoch FROM journal_retire_pending AS pending \
                     LEFT JOIN journal_chat_state AS head ON head.session_id=pending.session_id \
                     WHERE pending.session_id<=? ORDER BY pending.session_id LIMIT 16",
                )?;
                let rows = stmt
                    .query_map([&through_id], map_retired_head)?
                    .collect::<Result<Vec<_>, _>>()?;
                rows
            };
            Ok(json!({ "kind": "retired-heads", "heads": heads, "through": through_id }))
        }
        "attachment-claims" => {
            let after = req_i64(operation, "after")?;
            let mut stmt = conn.prepare_cached(
                "SELECT rowid, upload_id, session_id FROM agent_session_attachment_claims WHERE rowid>? ORDER BY rowid LIMIT 128",
            )?;
            let claims: Vec<Value> = stmt
                .query_map([after], |row| {
                    Ok(json!({
                        "rowid": row.get::<_, i64>(0)?,
                        "uploadId": value_to_string(row.get_ref(1)?),
                        "sessionId": value_to_string(row.get_ref(2)?),
                    }))
                })?
                .collect::<Result<_, _>>()?;
            Ok(json!({ "kind": "attachment-claims", "claims": claims }))
        }
        "attachment-sessions" => {
            let upload_id = req_str(operation, "uploadId")?;
            let mut stmt = conn.prepare_cached(
                "SELECT session_id FROM agent_session_attachment_claims WHERE upload_id=?",
            )?;
            let session_ids: Vec<String> = stmt
                .query_map([upload_id], |row| Ok(value_to_string(row.get_ref(0)?)))?
                .collect::<Result<_, _>>()?;
            Ok(json!({ "kind": "attachment-sessions", "sessionIds": session_ids }))
        }
        "attachment-sweeps" => {
            let after = operation["after"].as_str();
            let upload_ids: Vec<String> = if let Some(after_id) = after {
                let mut stmt = conn.prepare_cached(
                    "SELECT upload_id FROM agent_session_attachment_sweeps WHERE upload_id>? ORDER BY upload_id LIMIT 128",
                )?;
                let rows = stmt
                    .query_map([after_id], |row| Ok(value_to_string(row.get_ref(0)?)))?
                    .collect::<Result<Vec<_>, _>>()?;
                rows
            } else {
                let mut stmt = conn.prepare_cached(
                    "SELECT upload_id FROM agent_session_attachment_sweeps ORDER BY upload_id LIMIT 128",
                )?;
                let rows = stmt
                    .query_map([], |row| Ok(value_to_string(row.get_ref(0)?)))?
                    .collect::<Result<Vec<_>, _>>()?;
                rows
            };
            Ok(json!({ "kind": "attachment-sweeps", "uploadIds": upload_ids }))
        }
        "forgotten-chats" => {
            let after = operation["after"].as_str().unwrap_or("");
            let start = format!("{FORGOTTEN_CHAT_KEY}{after}");
            let prefix_start = (FORGOTTEN_CHAT_KEY.len() + 1) as i64;
            let mut stmt = conn.prepare_cached(
                "SELECT substr(key,?1) AS session_id FROM agent_session_store_meta WHERE key>?2 AND key<?3 ORDER BY key LIMIT 16",
            )?;
            let session_ids: Vec<String> = stmt
                .query_map(
                    params![prefix_start, start, FORGOTTEN_CHAT_KEY_END],
                    |row| Ok(value_to_string(row.get_ref(0)?)),
                )?
                .collect::<Result<_, _>>()?;
            Ok(json!({ "kind": "forgotten-chats", "sessionIds": session_ids }))
        }
        "chat-copy-state" => {
            let session_id = req_str(operation, "sessionId")?;
            let state = read_chat_copy_state(conn, session_id)?;
            Ok(json!({ "kind": "chat-copy-state", "state": state }))
        }
        "chat-exists" => {
            let session_id = req_str(operation, "sessionId")?;
            let state = read_chat_copy_state(conn, session_id)?;
            Ok(json!({ "kind": "chat-exists", "exists": state != "absent" }))
        }
        "deleted-chats" => {
            if !table_exists(conn, "agent_session_store_meta")? {
                return Ok(json!({ "kind": "deleted-chats", "chats": [] }));
            }
            let mut stmt = conn
                .prepare("SELECT value FROM agent_session_store_meta WHERE key>=?1 AND key<?2")?;
            let chats: Vec<Value> = stmt
                .query_map(params![DELETED_CHAT_KEY, DELETED_CHAT_KEY_END], |row| {
                    Ok(value_to_string(row.get_ref(0)?))
                })?
                .filter_map(|raw| {
                    let text = match raw {
                        Ok(t) => t,
                        Err(e) => return Some(Err(e)),
                    };
                    match serde_json::from_str::<Value>(&text) {
                        Ok(val) if is_deleted_chat(&val) => Some(Ok(val)),
                        _ => None,
                    }
                })
                .collect::<Result<_, _>>()?;
            Ok(json!({ "kind": "deleted-chats", "chats": chats }))
        }
        "message-chats" => {
            let message_id = req_str(operation, "messageId")?;
            let mut stmt = conn.prepare_cached(
                "SELECT r.session_id FROM journal_submission_attempts r \
                 JOIN journal_chat_state c ON c.session_id=r.session_id AND c.epoch=r.epoch \
                 WHERE r.message_id=?1 AND r.current=1 \
                 UNION SELECT r.session_id FROM journal_queue_cards r \
                 JOIN journal_chat_state c ON c.session_id=r.session_id AND c.epoch=r.epoch \
                 WHERE r.message_id=?1",
            )?;
            let session_ids: Vec<String> = stmt
                .query_map([message_id], |row| Ok(value_to_string(row.get_ref(0)?)))?
                .collect::<Result<_, _>>()?;
            Ok(json!({ "kind": "message-chats", "sessionIds": session_ids }))
        }
        "usage-limit-chats" => {
            let wanted = operation["sessionIds"]
                .as_array()
                .ok_or(ReadError::Unsupported)?;
            let session_ids = if wanted.is_empty() {
                Some(Vec::new())
            } else if !index_exists(conn, "journal_items_usage_limit_status")? {
                None
            } else {
                let mut stmt = conn.prepare_cached(
                    "SELECT wanted.value AS session_id FROM json_each(?1) AS wanted \
                     LEFT JOIN journal_chat_state AS c ON c.session_id=wanted.value \
                     WHERE c.epoch IS NULL OR EXISTS ( \
                       SELECT 1 FROM journal_items INDEXED BY journal_items_usage_limit_status \
                       WHERE session_id=c.session_id AND epoch=c.epoch AND hidden=0 AND root=1 \
                         AND kind='status' AND turn_item_id IS NOT NULL \
                         AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.failure.kind') END)='usageLimitReached')",
                )?;
                let ids = stmt
                    .query_map([operation["sessionIds"].to_string()], |row| {
                        Ok(value_to_string(row.get_ref(0)?))
                    })?
                    .collect::<Result<Vec<_>, _>>()?;
                Some(ids)
            };
            Ok(json!({ "kind": "usage-limit-chats", "sessionIds": session_ids }))
        }
        _ => Err(ReadError::Unsupported),
    }
}

fn read_chat_copy_state(
    conn: &Connection,
    session_id: &str,
) -> Result<&'static str, rusqlite::Error> {
    let row: Option<Option<String>> = conn
        .query_row(
            "SELECT epoch FROM journal_chat_state WHERE session_id=?",
            [session_id],
            row_string_0,
        )
        .optional()?;
    Ok(match row {
        None => "absent",
        Some(None) => "pending",
        Some(Some(_)) => "copied",
    })
}

fn map_retired_head(row: &Row<'_>) -> rusqlite::Result<Value> {
    let session_id = value_to_string(row.get_ref(0)?);
    let generation = row.get::<_, i64>(1)?;
    let epoch = match row.get_ref(2)? {
        ValueRef::Null => None,
        other => Some(value_to_string(other)),
    };
    Ok(json!({
        "sessionId": session_id,
        "epoch": epoch,
        "generation": generation,
    }))
}

fn read_meta(conn: &Connection, key: &str) -> Result<Option<String>, rusqlite::Error> {
    conn.query_row(
        "SELECT value FROM agent_session_store_meta WHERE key=?",
        [key],
        row_string_0,
    )
    .optional()
    .map(|opt| opt.flatten())
}

fn is_deleted_chat(value: &Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    let Some(chat_id) = obj.get("chatId") else {
        return false;
    };
    if !chat_id.is_string() {
        return false;
    }
    let Some(session_ids) = obj.get("sessionIds").and_then(Value::as_array) else {
        return false;
    };
    if !session_ids.iter().all(Value::is_string) {
        return false;
    }
    let Some(conversations) = obj.get("conversations").and_then(Value::as_array) else {
        return false;
    };
    conversations.iter().all(|entry| {
        entry.as_object().is_some_and(|conv| {
            conv.get("provider").is_some_and(Value::is_string)
                && conv.get("providerSessionId").is_some_and(Value::is_string)
        })
    })
}

pub fn table_exists(conn: &Connection, name: &str) -> rusqlite::Result<bool> {
    schema_entry_exists(conn, "table", name)
}

pub fn index_exists(conn: &Connection, name: &str) -> rusqlite::Result<bool> {
    schema_entry_exists(conn, "index", name)
}

fn schema_entry_exists(conn: &Connection, kind: &str, name: &str) -> rusqlite::Result<bool> {
    conn.prepare_cached("SELECT 1 FROM sqlite_schema WHERE type=? AND name=?")?
        .exists([kind, name])
}

pub fn row_string_0(row: &Row<'_>) -> rusqlite::Result<Option<String>> {
    match row.get_ref(0)? {
        ValueRef::Null => Ok(None),
        other => Ok(Some(value_to_string(other))),
    }
}

pub fn value_to_string(val: ValueRef<'_>) -> String {
    match val {
        ValueRef::Null => "null".to_string(),
        ValueRef::Integer(i) => i.to_string(),
        ValueRef::Real(f) => f.to_string(),
        ValueRef::Text(bytes) => String::from_utf8_lossy(bytes).into_owned(),
        ValueRef::Blob(bytes) => String::from_utf8_lossy(bytes).into_owned(),
    }
}

pub fn text_col(row: &Row<'_>, col: &str) -> rusqlite::Result<Option<String>> {
    match row.get_ref(col)? {
        ValueRef::Text(bytes) => Ok(Some(String::from_utf8_lossy(bytes).into_owned())),
        _ => Ok(None),
    }
}

pub fn number_col(row: &Row<'_>, col: &str) -> rusqlite::Result<Option<serde_json::Number>> {
    match row.get_ref(col)? {
        ValueRef::Integer(i) => Ok(Some(serde_json::Number::from(i))),
        ValueRef::Real(f) => Ok(serde_json::Number::from_f64(f)),
        _ => Ok(None),
    }
}

pub fn req_str<'a>(obj: &'a Value, key: &str) -> Result<&'a str, ReadError> {
    obj[key]
        .as_str()
        .ok_or_else(|| ReadError::Message(format!("missing string field `{key}`")))
}

pub fn req_i64(obj: &Value, key: &str) -> Result<i64, ReadError> {
    obj[key]
        .as_i64()
        .or_else(|| obj[key].as_f64().map(|f| f as i64))
        .ok_or_else(|| ReadError::Message(format!("missing integer field `{key}`")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_db() -> Connection {
        let conn = Connection::open_in_memory().expect("in-memory sqlite");
        conn.execute_batch(
            "
            CREATE TABLE agent_session_store_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE agent_session_command_receipts (
              operation_id TEXT NOT NULL, session_id TEXT NOT NULL, caller_key TEXT NOT NULL,
              method TEXT NOT NULL, fingerprint TEXT NOT NULL, status TEXT NOT NULL,
              result_json TEXT, rejection_json TEXT, accepted_at INTEGER NOT NULL,
              PRIMARY KEY(operation_id, caller_key)
            );
            CREATE TABLE agent_session_attachment_claims (
              upload_id TEXT NOT NULL, session_id TEXT NOT NULL, claimed_at INTEGER NOT NULL,
              PRIMARY KEY(upload_id, session_id)
            );
            CREATE TABLE agent_session_attachment_sweeps (
              upload_id TEXT NOT NULL PRIMARY KEY, started_at INTEGER NOT NULL
            );
            CREATE TABLE journal_chat_state (
              session_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, epoch TEXT
            );
            CREATE TABLE journal_retire_pending (
              session_id TEXT PRIMARY KEY, generation INTEGER NOT NULL
            ) WITHOUT ROWID;
            CREATE TABLE journal_submission_attempts (
              session_id TEXT NOT NULL, epoch TEXT NOT NULL, message_id TEXT NOT NULL,
              attempt_sequence INTEGER NOT NULL, attempt_index INTEGER NOT NULL,
              current INTEGER NOT NULL, item_id TEXT NOT NULL, payload_json TEXT NOT NULL,
              provider_item_id TEXT,
              PRIMARY KEY(session_id, epoch, message_id, attempt_sequence, attempt_index)
            );
            CREATE UNIQUE INDEX journal_submission_item
              ON journal_submission_attempts(session_id, epoch, item_id) WHERE current=1;
            CREATE TABLE journal_queue_cards (
              session_id TEXT NOT NULL, epoch TEXT NOT NULL, message_id TEXT NOT NULL,
              PRIMARY KEY(session_id, epoch, message_id)
            );
            CREATE TABLE journal_connector_replies (
              account TEXT NOT NULL, delivery_id TEXT NOT NULL, source TEXT NOT NULL,
              external_id TEXT NOT NULL, session_id TEXT NOT NULL, epoch TEXT NOT NULL,
              message_id TEXT NOT NULL, queued INTEGER NOT NULL, outcome TEXT,
              answer_delivery_id TEXT, turn_item_id TEXT, prose TEXT, failure_json TEXT,
              links_json TEXT, filled_at INTEGER, sent_at INTEGER, took_ms INTEGER,
              turn_started_at INTEGER, cut_turn_id TEXT, cut_kind TEXT,
              claim_message_id TEXT, quiet_rule TEXT, tools_ran INTEGER, empty_retried INTEGER,
              PRIMARY KEY(account, delivery_id)
            ) WITHOUT ROWID;
            CREATE TABLE journal_rewind_checkpoints (
              session_id TEXT NOT NULL, item_id TEXT NOT NULL, checkpoint_ref TEXT NOT NULL,
              cwd TEXT NOT NULL, wsl_distro TEXT, git_common_dir TEXT,
              status TEXT NOT NULL, captured_at INTEGER NOT NULL,
              PRIMARY KEY(session_id, item_id)
            ) WITHOUT ROWID;
            CREATE TABLE pr_chat_actions (
              chat_id TEXT NOT NULL, anchor_item_id TEXT NOT NULL, anchor_revision INTEGER NOT NULL,
              forge_host TEXT NOT NULL, owner TEXT NOT NULL, repo TEXT NOT NULL, number INTEGER NOT NULL,
              kind TEXT NOT NULL, head_sha TEXT, observed_at INTEGER NOT NULL,
              PRIMARY KEY (chat_id, anchor_item_id, forge_host, owner, repo, number, kind)
            );
            CREATE TABLE pr_check_events (
              id INTEGER PRIMARY KEY AUTOINCREMENT, pr_key TEXT NOT NULL, head_sha TEXT NOT NULL,
              occurrence INTEGER NOT NULL, verdict TEXT NOT NULL, completed_at INTEGER NOT NULL,
              observed_at INTEGER NOT NULL, is_current_head INTEGER NOT NULL
            );
            CREATE TABLE pr_event_deliveries (
              chat_id TEXT NOT NULL, event_id INTEGER NOT NULL, state TEXT NOT NULL, item_id TEXT,
              PRIMARY KEY (chat_id, event_id)
            );
            CREATE TABLE pr_pending_heads (
              pr_key TEXT NOT NULL, head_sha TEXT NOT NULL, first_seen_at INTEGER NOT NULL,
              moved_at INTEGER, expires_at INTEGER, PRIMARY KEY (pr_key, head_sha)
            );
            CREATE TABLE pr_pending_actions (
              chat_id TEXT NOT NULL, anchor_item_id TEXT NOT NULL, anchor_revision INTEGER NOT NULL,
              evidence_json TEXT NOT NULL, finished_at INTEGER NOT NULL,
              resolve_deadline_at INTEGER NOT NULL, verify_deadline_at INTEGER NOT NULL,
              next_attempt_at INTEGER NOT NULL, attempts INTEGER NOT NULL,
              PRIMARY KEY (chat_id, anchor_item_id)
            );
            ",
        )
        .expect("schema");
        conn
    }

    #[test]
    fn reads_basic_chat_and_session_queries() {
        let conn = test_db();
        conn.execute(
            "INSERT INTO journal_chat_state VALUES ('s1', 'w1', 'e1'), ('s2', 'w1', NULL)",
            [],
        )
        .unwrap();
        let epoch = read_database(&conn, &json!({ "kind": "epoch", "sessionId": "s1" }))
            .ok()
            .unwrap();
        assert_eq!(epoch, json!({ "kind": "epoch", "epoch": "e1" }));

        let copy_state = read_database(
            &conn,
            &json!({ "kind": "chat-copy-state", "sessionId": "s2" }),
        )
        .ok()
        .unwrap();
        assert_eq!(
            copy_state,
            json!({ "kind": "chat-copy-state", "state": "pending" })
        );

        let absent = read_database(
            &conn,
            &json!({ "kind": "chat-exists", "sessionId": "none" }),
        )
        .ok()
        .unwrap();
        assert_eq!(absent, json!({ "kind": "chat-exists", "exists": false }));
    }

    #[test]
    fn validates_command_receipts() {
        let conn = test_db();
        conn.execute(
            "INSERT INTO agent_session_command_receipts VALUES \
             ('op1', 's1', 'c1', 'send', 'fp1', 'accepted', '{\"kind\":\"stop\"}', NULL, 42)",
            [],
        )
        .unwrap();
        let ok = read_database(
            &conn,
            &json!({ "kind": "receipt", "scope": { "kind": "global" }, "operationId": "op1" }),
        )
        .ok()
        .unwrap();
        assert_eq!(ok["receipt"]["verdict"], json!("readable"));
        assert_eq!(
            ok["receipt"]["receipt"]["result"],
            json!({ "kind": "stop" })
        );
    }
}
