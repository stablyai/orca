use crate::database_read::{number_col, req_i64, req_str, text_col};
use crate::ipc::ReadError;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::{json, Value};

pub fn read_pr_watch(conn: &Connection, operation: &Value) -> Result<Value, ReadError> {
    let kind = operation["kind"].as_str().unwrap_or("");
    match kind {
        "due" => {
            let now = req_i64(operation, "now")?;
            let limit = req_i64(operation, "limit")?;
            let running = operation["running"].as_array().cloned().unwrap_or_default();
            let running_json =
                serde_json::to_string(&running).map_err(|e| ReadError::Message(e.to_string()))?;
            let mut stmt = conn.prepare_cached(
                "SELECT * FROM pr_pending_actions WHERE next_attempt_at <= ? \
                 AND chat_id || char(0) || anchor_item_id NOT IN (SELECT value FROM json_each(?)) \
                 ORDER BY next_attempt_at LIMIT ?",
            )?;
            let rows = stmt
                .query_map(params![now, running_json, limit], pending_action_from_row)?
                .collect::<Result<Vec<_>, _>>()?;
            let mut result = Vec::new();
            for row in rows {
                if let Some(item) = row? {
                    result.push(item);
                }
            }
            Ok(Value::Array(result))
        }
        "next" => {
            let after = req_i64(operation, "after")?;
            let next: Option<serde_json::Number> = conn
                .query_row(
                    "SELECT MIN(next_attempt_at) AS next FROM pr_pending_actions WHERE next_attempt_at > ?",
                    [after],
                    |row| number_col(row, "next"),
                )
                .optional()?
                .flatten();
            Ok(match next {
                Some(n) => Value::Number(n),
                None => Value::Null,
            })
        }
        "heads" => {
            let pr_key = operation["prKey"].as_str();
            let heads = if let Some(key) = pr_key {
                let mut stmt =
                    conn.prepare_cached("SELECT * FROM pr_pending_heads WHERE pr_key = ?")?;
                let rows = stmt
                    .query_map([key], pending_head_from_row)?
                    .collect::<Result<Vec<_>, _>>()?;
                rows.into_iter().flatten().collect::<Vec<_>>()
            } else {
                let mut stmt = conn.prepare_cached("SELECT * FROM pr_pending_heads")?;
                let rows = stmt
                    .query_map([], pending_head_from_row)?
                    .collect::<Result<Vec<_>, _>>()?;
                rows.into_iter().flatten().collect::<Vec<_>>()
            };
            Ok(Value::Array(heads))
        }
        "oldest-delivery" => {
            let chat_id = req_str(operation, "chatId")?;
            let row = conn
                .query_row(
                    "SELECT e.id, e.pr_key, e.head_sha, e.occurrence, e.verdict, e.completed_at \
                     FROM pr_event_deliveries d \
                     JOIN pr_check_events e ON e.id = d.event_id \
                     WHERE d.chat_id = ? AND d.state = 'pending' ORDER BY e.id LIMIT 1",
                    [chat_id],
                    oldest_delivery_from_row,
                )
                .optional()?
                .flatten();
            Ok(row.unwrap_or(Value::Null))
        }
        "has-delivery" => {
            let chat_id = req_str(operation, "chatId")?;
            let has = conn
                .query_row(
                    "SELECT 1 FROM pr_event_deliveries WHERE chat_id = ? AND state = 'pending' LIMIT 1",
                    [chat_id],
                    |_| Ok(true),
                )
                .optional()?
                .unwrap_or(false);
            Ok(Value::Bool(has))
        }
        "owed-chats" => {
            let mut stmt = conn.prepare_cached(
                "SELECT DISTINCT chat_id FROM pr_event_deliveries WHERE state = 'pending'",
            )?;
            let ids = stmt
                .query_map([], |row| text_col(row, "chat_id"))?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(Value::Array(
                ids.into_iter().flatten().map(Value::String).collect(),
            ))
        }
        "watch-chats" => {
            let mut stmt = conn.prepare_cached(
                "SELECT chat_id FROM pr_chat_actions UNION SELECT chat_id FROM pr_event_deliveries \
                 UNION SELECT chat_id FROM pr_pending_actions",
            )?;
            let ids = stmt
                .query_map([], |row| text_col(row, "chat_id"))?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(Value::Array(
                ids.into_iter().flatten().map(Value::String).collect(),
            ))
        }
        _ => Err(ReadError::Unsupported),
    }
}

fn pending_action_from_row(row: &Row<'_>) -> rusqlite::Result<Result<Option<Value>, ReadError>> {
    let chat_id = text_col(row, "chat_id")?;
    let item_id = text_col(row, "anchor_item_id")?;
    let evidence = text_col(row, "evidence_json")?;
    let revision = number_col(row, "anchor_revision")?;
    let finished_at = number_col(row, "finished_at")?;
    let resolve_deadline_at = number_col(row, "resolve_deadline_at")?;
    let verify_deadline_at = number_col(row, "verify_deadline_at")?;
    let attempts = number_col(row, "attempts")?;

    let (
        Some(chat_id),
        Some(item_id),
        Some(evidence),
        Some(revision),
        Some(finished_at),
        Some(resolve_deadline_at),
        Some(verify_deadline_at),
        Some(attempts),
    ) = (
        chat_id,
        item_id,
        evidence,
        revision,
        finished_at,
        resolve_deadline_at,
        verify_deadline_at,
        attempts,
    )
    else {
        return Ok(Ok(None));
    };

    let obligations: Value = match serde_json::from_str(&evidence) {
        Ok(val) => val,
        Err(err) => return Ok(Err(ReadError::Message(err.to_string()))),
    };

    Ok(Ok(Some(json!({
        "chatId": chat_id,
        "anchor": { "itemId": item_id, "revision": revision },
        "obligations": obligations,
        "finishedAt": finished_at,
        "resolveDeadlineAt": resolve_deadline_at,
        "verifyDeadlineAt": verify_deadline_at,
        "attempts": attempts,
    }))))
}

fn pending_head_from_row(row: &Row<'_>) -> rusqlite::Result<Option<Value>> {
    let Some(pr_key) = text_col(row, "pr_key")? else {
        return Ok(None);
    };
    let Some(head_sha) = text_col(row, "head_sha")? else {
        return Ok(None);
    };
    let moved_at = number_col(row, "moved_at")?;
    let expires_at = number_col(row, "expires_at")?;
    Ok(Some(json!({
        "prKey": pr_key,
        "headSha": head_sha,
        "movedAt": moved_at,
        "expiresAt": expires_at,
    })))
}

fn oldest_delivery_from_row(row: &Row<'_>) -> rusqlite::Result<Option<Value>> {
    let Some(event_id) = number_col(row, "id")? else {
        return Ok(None);
    };
    let Some(pr_key) = text_col(row, "pr_key")? else {
        return Ok(None);
    };
    let Some(head_sha) = text_col(row, "head_sha")? else {
        return Ok(None);
    };
    let Some(occurrence) = number_col(row, "occurrence")? else {
        return Ok(None);
    };
    let Some(verdict) = text_col(row, "verdict")? else {
        return Ok(None);
    };
    let Some(completed_at) = number_col(row, "completed_at")? else {
        return Ok(None);
    };
    if verdict != "failure" && verdict != "success" {
        return Ok(None);
    }
    Ok(Some(json!({
        "eventId": event_id,
        "prKey": pr_key,
        "headSha": head_sha,
        "occurrence": occurrence,
        "verdict": verdict,
        "completedAt": completed_at,
    })))
}
