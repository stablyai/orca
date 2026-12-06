use crate::database_read::{req_i64, req_str, row_string_0, value_to_string};
use crate::ipc::ReadError;
use rusqlite::{params, types::ValueRef, Connection, OptionalExtension, Row};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

const SELECT_COLUMNS: &str =
    "session_id, item_id, checkpoint_ref, cwd, wsl_distro, git_common_dir, status, captured_at";

pub fn read_rewind_checkpoints(conn: &Connection, operation: &Value) -> Result<Value, ReadError> {
    let kind = operation["kind"].as_str().unwrap_or("");
    match kind {
        "lookup" => {
            let session_id = req_str(operation, "sessionId")?;
            let item_id = req_str(operation, "itemId")?;
            let sql = format!(
                "SELECT {SELECT_COLUMNS} FROM journal_rewind_checkpoints WHERE session_id=? AND item_id=?"
            );
            if let Some(direct) = conn
                .query_row(&sql, params![session_id, item_id], decode_row)
                .optional()?
            {
                return Ok(direct);
            }
            for row in list_session_rows(conn, session_id)? {
                let row_item_id = row["itemId"].as_str().unwrap_or("");
                if read_checkpoint_provider_item_id(conn, session_id, row_item_id)?.as_deref()
                    == Some(item_id)
                {
                    return Ok(row);
                }
            }
            Ok(Value::Null)
        }
        "latest-ready" => {
            let session_id = req_str(operation, "sessionId")?;
            let cwd = req_str(operation, "cwd")?;
            let row = if let Some(distro) = operation["wslDistro"].as_str() {
                let sql = format!(
                    "SELECT {SELECT_COLUMNS} FROM journal_rewind_checkpoints \
                     WHERE session_id=? AND cwd=? AND wsl_distro=? AND status='ready' \
                     ORDER BY captured_at DESC LIMIT 1"
                );
                conn.query_row(&sql, params![session_id, cwd, distro], decode_row)
                    .optional()?
            } else {
                let sql = format!(
                    "SELECT {SELECT_COLUMNS} FROM journal_rewind_checkpoints \
                     WHERE session_id=? AND cwd=? AND wsl_distro IS NULL AND status='ready' \
                     ORDER BY captured_at DESC LIMIT 1"
                );
                conn.query_row(&sql, params![session_id, cwd], decode_row)
                    .optional()?
            };
            Ok(row.unwrap_or(Value::Null))
        }
        "list-session" => {
            let session_id = req_str(operation, "sessionId")?;
            Ok(Value::Array(list_session_rows(conn, session_id)?))
        }
        "count-session" => {
            let session_id = req_str(operation, "sessionId")?;
            let count: i64 = conn.query_row(
                "SELECT COUNT(*) AS count FROM journal_rewind_checkpoints WHERE session_id=?",
                [session_id],
                |row| row.get(0),
            )?;
            Ok(json!(count))
        }
        "list-deleting" => {
            let limit = req_i64(operation, "limit")?;
            let sql = format!(
                "SELECT {SELECT_COLUMNS} FROM journal_rewind_checkpoints \
                 WHERE status='deleting' ORDER BY captured_at ASC LIMIT ?"
            );
            let mut stmt = conn.prepare_cached(&sql)?;
            let rows = stmt
                .query_map([limit], decode_row)?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(Value::Array(rows))
        }
        "filter-deleting" => {
            let session_id = req_str(operation, "sessionId")?;
            let item_ids = operation["itemIds"]
                .as_array()
                .ok_or_else(|| ReadError::Message("missing itemIds array".to_string()))?;
            let mut stmt = conn.prepare_cached(
                "SELECT 1 FROM journal_rewind_checkpoints WHERE session_id=? AND item_id=? AND status='deleting'",
            )?;
            let mut filtered = Vec::new();
            for item_id in item_ids {
                let Some(id) = item_id.as_str() else {
                    continue;
                };
                if stmt
                    .query_row(params![session_id, id], |_| Ok(true))
                    .optional()?
                    .unwrap_or(false)
                {
                    filtered.push(Value::String(id.to_string()));
                }
            }
            Ok(Value::Array(filtered))
        }
        "select-for-prune" => {
            let session_id = req_str(operation, "sessionId")?;
            let item_ids = operation["itemIds"]
                .as_array()
                .ok_or_else(|| ReadError::Message("missing itemIds array".to_string()))?;
            let rows = list_session_rows(conn, session_id)?;
            if rows.is_empty() || item_ids.is_empty() {
                return Ok(Value::Array(Vec::new()));
            }
            let wanted: HashSet<&str> = item_ids.iter().filter_map(Value::as_str).collect();
            let mut matched = Vec::new();
            for row in rows {
                let row_item_id = row["itemId"].as_str().unwrap_or("");
                if wanted.contains(row_item_id) {
                    matched.push(row);
                    continue;
                }
                if let Some(provider_id) =
                    read_checkpoint_provider_item_id(conn, session_id, row_item_id)?
                {
                    if wanted.contains(provider_id.as_str()) {
                        matched.push(row);
                    }
                }
            }
            Ok(Value::Array(matched))
        }
        "list-excess" => {
            let session_id = req_str(operation, "sessionId")?;
            let max_ready = req_i64(operation, "maxReady")?;
            let max_total = req_i64(operation, "maxTotal")?;
            let rows = list_session_rows(conn, session_id)?;
            let mut order: Vec<String> = Vec::new();
            let mut excess: HashMap<String, Value> = HashMap::new();
            let mut ready_seen: i64 = 0;
            for (index, row) in rows.into_iter().enumerate() {
                let item_id = row["itemId"].as_str().unwrap_or("").to_string();
                let mut add = false;
                if row["status"].as_str() == Some("ready") {
                    ready_seen += 1;
                    if ready_seen > max_ready {
                        add = true;
                    }
                }
                if (index as i64) >= max_total {
                    add = true;
                }
                if add {
                    if !excess.contains_key(&item_id) {
                        order.push(item_id.clone());
                    }
                    excess.insert(item_id, row);
                }
            }
            let out = order
                .into_iter()
                .filter_map(|id| excess.remove(&id))
                .collect();
            Ok(Value::Array(out))
        }
        _ => Err(ReadError::Unsupported),
    }
}

fn list_session_rows(conn: &Connection, session_id: &str) -> rusqlite::Result<Vec<Value>> {
    let sql = format!(
        "SELECT {SELECT_COLUMNS} FROM journal_rewind_checkpoints WHERE session_id=? ORDER BY captured_at DESC"
    );
    let mut stmt = conn.prepare_cached(&sql)?;
    let rows = stmt
        .query_map([session_id], decode_row)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn read_checkpoint_provider_item_id(
    conn: &Connection,
    session_id: &str,
    submission_item_id: &str,
) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT a.provider_item_id FROM journal_chat_state c \
         JOIN journal_submission_attempts a INDEXED BY journal_submission_item \
           ON a.session_id=c.session_id AND a.epoch=c.epoch AND a.item_id=? AND a.current=1 \
         WHERE c.session_id=? \
         LIMIT 1",
        params![submission_item_id, session_id],
        row_string_0,
    )
    .optional()
    .map(|opt| opt.flatten())
}

fn decode_row(row: &Row<'_>) -> rusqlite::Result<Value> {
    let status_raw = value_to_string(row.get_ref(6)?);
    let status = match status_raw.as_str() {
        "capturing" | "ready" | "missing" | "error" | "stale" | "deleting" => status_raw.as_str(),
        _ => "error",
    };
    let wsl_distro = match row.get_ref(4)? {
        ValueRef::Null => None,
        other => Some(value_to_string(other)),
    };
    let git_common_dir = match row.get_ref(5)? {
        ValueRef::Null => None,
        other => Some(value_to_string(other)),
    };
    let captured_at = match row.get_ref(7)? {
        ValueRef::Integer(i) => serde_json::Number::from(i),
        ValueRef::Real(f) => serde_json::Number::from_f64(f).unwrap_or_else(|| 0.into()),
        _ => 0.into(),
    };
    Ok(json!({
        "sessionId": value_to_string(row.get_ref(0)?),
        "itemId": value_to_string(row.get_ref(1)?),
        "checkpointRef": value_to_string(row.get_ref(2)?),
        "cwd": value_to_string(row.get_ref(3)?),
        "wslDistro": wsl_distro,
        "gitCommonDir": git_common_dir,
        "status": status,
        "capturedAt": captured_at,
    }))
}
