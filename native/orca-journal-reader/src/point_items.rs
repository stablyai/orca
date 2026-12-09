use crate::database_read::{req_i64, req_str, row_string_0};
use crate::ipc::ReadError;
use crate::journal_item::{
    agent_journal_item_for_wire, bounded_stored_json_from_row, bounded_stored_json_sql,
    canonical_item_id, claude_background_task_prefix, claude_prompt_uuid_for_submission,
    context_epoch, decompress_wire_blob, display_turn_state, hydrate_item_owner,
    hydrate_message_body_owner_val, hydrate_stored_item_value, hydrated_item_owner_wire_bytes,
    journal_domain_item_detail, journal_item_output_preview, json_bytes, legacy_item_key,
    parse_item_key, provider_key_part, read_journal_domain_stop_states, read_stored_item,
    resolve_journal_domain_display, sha256_hex, stored_text_json_bytes, submission_key,
    text_tail_revision, ParsedItemKey, AGENT_SESSION_ITEM_WIRE_VERSION,
    ITEMS_BY_KIND_PAGE_JSON_BUDGET, JOURNAL_COMPRESSED_WIRE_VERSION,
};
use crate::journal_rules::{
    is_context_clear, latest_context_facts, latest_structured_prompt, parse_json_str, read_turn,
    thread_goal_source, turn_outcome,
};
use rusqlite::{params, types::ValueRef, Connection, OptionalExtension, Row};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

const JOURNAL_HISTORY_ITEMS_LIMIT: usize = 4_096;
const JOURNAL_HISTORY_ITEMS_BYTES: usize = 16 * 1024 * 1024;
const JOURNAL_KEY_BATCH_KEYS: usize = 1_024;
const JOURNAL_HISTORY_ITEMS_PAGE_ENTRY_BYTES: usize = 2 * 1024 * 1024 - 64 * 1024;
const ACP_KINDS: &str = "('message','tool-call','diff','approval','question','status','turn')";
const ACP_TURNS_PAGE: usize = 1_024;

pub fn context_head(conn: &Connection, session: &str, epoch: &str) -> Result<Value, ReadError> {
    let row = conn
        .query_row(
            "SELECT epoch, last_sequence, context_boundary FROM journal_chat_state WHERE session_id=?",
            [session],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            },
        )
        .optional()?;
    let Some((Some(head_epoch), seq, boundary)) = row else {
        return Err(ReadError::Message(
            "journal item read targets a chat epoch that is not current".to_owned(),
        ));
    };
    if head_epoch != epoch {
        return Err(ReadError::Message(
            "journal item read targets a chat epoch that is not current".to_owned(),
        ));
    }
    Ok(json!({ "epoch": context_epoch(epoch, boundary), "sequence": seq }))
}

pub fn visible_item(
    conn: &Connection,
    session: &str,
    epoch: &str,
    item_id: &str,
) -> Result<Option<Value>, ReadError> {
    let sql = format!(
        "SELECT {}, item_owner_json FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0",
        bounded_stored_json_sql("payload_json", "payload_json", None, None)
    );
    let row = conn
        .query_row(&sql, params![session, epoch, item_id], |row| {
            let owner = row.get::<_, Option<String>>("item_owner_json")?;
            Ok((bounded_stored_json_from_row(row, "payload_json"), owner))
        })
        .optional()?;
    match row {
        None => Ok(None),
        Some((json_res, owner)) => {
            let json_str = json_res?;
            Ok(Some(read_stored_item(
                conn,
                session,
                epoch,
                &json_str,
                None,
                owner.as_deref(),
            )?))
        }
    }
}

pub fn read_item(
    conn: &Connection,
    session: &str,
    epoch: &str,
    item_id: &str,
) -> Result<Value, ReadError> {
    Ok(json!({ "kind": "item", "item": visible_item(conn, session, epoch, item_id)? }))
}

pub fn read_item_detail(
    conn: &Connection,
    session: &str,
    epoch: &str,
    item_id: &str,
) -> Result<Value, ReadError> {
    let detail_json_expr = format!(
        "CASE WHEN wire_version={AGENT_SESSION_ITEM_WIRE_VERSION} THEN COALESCE(detail_json,payload_json) ELSE payload_json END"
    );
    let detail_bytes_expr = format!(
        "CASE WHEN wire_version={AGENT_SESSION_ITEM_WIRE_VERSION} THEN COALESCE(octet_length(detail_json),octet_length(payload_json)) ELSE octet_length(payload_json) END"
    );
    let sql = format!(
        "SELECT wire_version, item_owner_json, {} FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0",
        bounded_stored_json_sql(
            &detail_json_expr,
            "detail_json",
            Some(&detail_bytes_expr),
            Some("payload_json")
        )
    );
    let row = conn
        .query_row(&sql, params![session, epoch, item_id], |row| {
            Ok((
                row.get::<_, Option<i64>>("wire_version")?,
                row.get::<_, Option<String>>("item_owner_json")?,
                bounded_stored_json_from_row(row, "detail_json"),
            ))
        })
        .optional()?;
    let Some((wire_version, owner_json, json_res)) = row else {
        return Ok(json!({ "kind": "item-detail", "item": Value::Null }));
    };
    let detail_raw = json_res?;
    let parsed = parse_json_str(&detail_raw)?;
    let item = hydrate_stored_item_value(
        conn,
        session,
        epoch,
        parsed.clone(),
        None,
        owner_json.as_deref(),
    )?;
    let result = if wire_version == Some(AGENT_SESSION_ITEM_WIRE_VERSION)
        || wire_version == Some(JOURNAL_COMPRESSED_WIRE_VERSION)
    {
        Some(item)
    } else {
        let ids = vec![item_id.to_owned()];
        let states = read_journal_domain_stop_states(conn, session, epoch, &ids)?;
        let turn_state = display_turn_state(&item, &states);
        let displayed =
            resolve_journal_domain_display(item.clone(), wire_version, None, turn_state);
        let same_as_parsed = item == parsed;
        journal_domain_item_detail(
            &item,
            if same_as_parsed {
                Some(detail_raw.as_str())
            } else {
                None
            },
            displayed,
        )
    };
    Ok(json!({ "kind": "item-detail", "item": result }))
}

pub fn read_submission_body(
    conn: &Connection,
    session: &str,
    epoch: &str,
    message_id: &str,
    family: bool,
) -> Result<Value, ReadError> {
    let query_col = |column: &str| -> rusqlite::Result<Option<(Option<String>, Option<String>)>> {
        let sql = format!(
            "SELECT attempt.admission_body_json, item.payload_json
             FROM journal_submission_attempts AS attempt LEFT JOIN journal_items AS item
               ON item.session_id=attempt.session_id AND item.epoch=attempt.epoch AND item.item_id=attempt.item_id
             WHERE attempt.session_id=? AND attempt.epoch=? AND attempt.{column}=? AND attempt.current=1
             ORDER BY attempt.attempt_sequence DESC LIMIT 1"
        );
        conn.query_row(&sql, params![session, epoch, message_id], |row| {
            Ok((
                row.get::<_, Option<String>>(0)?,
                row.get::<_, Option<String>>(1)?,
            ))
        })
        .optional()
    };
    let row = match query_col("message_id")? {
        Some(r) => Some(r),
        None if family => query_col("admission_family_id")?,
        None => None,
    };
    let body = match row {
        Some((Some(adm), _)) => Some(parse_json_str(&adm)?),
        Some((None, Some(payload))) => {
            let item = parse_json_str(&payload)?;
            if item["body"]["kind"].as_str() == Some("message") {
                Some(item["body"].clone())
            } else {
                None
            }
        }
        _ => None,
    };
    Ok(json!({ "kind": "submission-body", "body": body }))
}

/// Preview pages stay within the reply size less an envelope reserve (Node's 1,507,328 B).
const ITEMS_BY_KIND_PREVIEW_PAGE_BUDGET: usize = 1_507_328;

/// UTF-8 JSON bytes of a preview as emitted, plus its separating comma.
pub fn preview_page_bytes(preview: &Value) -> usize {
    serde_json::to_vec(preview).map_or(0, |bytes| bytes.len() + 1)
}

pub fn read_items_by_kind(
    conn: &Connection,
    session: &str,
    epoch: &str,
    operation: &Value,
) -> Result<Value, ReadError> {
    let kinds_arr = operation["kinds"]
        .as_array()
        .ok_or_else(|| ReadError::Message("kinds must be an array".to_owned()))?;
    let running = operation["running"].as_bool() == Some(true);
    let agent_id = operation["agentId"].as_str();
    let after_ordinal = req_i64(operation, "afterOrdinal")?;
    let limit = req_i64(operation, "limit")?.max(0) as usize;
    let previews = operation["outputs"].as_str() == Some("preview");

    let sql = if agent_id.is_some() {
        format!(
            "SELECT item_id,ordinal FROM journal_items
             WHERE session_id=? AND epoch=? AND hidden=0 AND producer_agent_id IS NOT NULL
               AND producer_agent_id=? AND kind=? AND ordinal>?
               {}
             ORDER BY ordinal LIMIT ?",
            if running {
                "AND lifecycle_state='running'"
            } else {
                ""
            }
        )
    } else if running {
        "SELECT item_id,ordinal FROM journal_items INDEXED BY journal_items_unsettled
         WHERE session_id=? AND epoch=? AND hidden=0
           AND (lifecycle_state IN ('running','pending') OR live_work=1)
           AND lifecycle_state='running' AND kind=? AND ordinal>?
         ORDER BY ordinal LIMIT ?"
            .to_owned()
    } else {
        "SELECT item_id,ordinal FROM journal_items INDEXED BY journal_items_kind
         WHERE session_id=? AND epoch=? AND hidden=0 AND kind=? AND ordinal>?
         ORDER BY ordinal LIMIT ?"
            .to_owned()
    };

    let mut seen_kinds = Vec::new();
    let mut kind_set = HashSet::new();
    for k in kinds_arr {
        if let Some(s) = k.as_str() {
            if kind_set.insert(s.to_owned()) {
                seen_kinds.push(s.to_owned());
            }
        }
    }

    let mut headers: Vec<(String, i64)> = Vec::new();
    let mut header_stmt = conn.prepare_cached(&sql)?;
    let limit_plus = (limit + 1) as i64;
    for kind in seen_kinds {
        if let Some(aid) = agent_id {
            let rows = header_stmt.query_map(
                params![session, epoch, aid, kind, after_ordinal, limit_plus],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
            )?;
            for r in rows {
                headers.push(r?);
            }
        } else {
            let rows = header_stmt.query_map(
                params![session, epoch, kind, after_ordinal, limit_plus],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
            )?;
            for r in rows {
                headers.push(r?);
            }
        }
    }
    headers.sort_by_key(|(_, ord)| *ord);
    let has_more = headers.len() > limit;
    let chosen: Vec<(String, i64)> = headers.into_iter().take(limit).collect();
    let mut next_ordinal = if has_more {
        chosen.last().map(|(_, ord)| *ord)
    } else {
        None
    };

    let payload_col =
        bounded_stored_json_sql("payload_json", "payload_json", None, Some("payload_json"));
    let row_sql = if previews {
        format!(
            "SELECT {payload_col}, ordinal FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?"
        )
    } else {
        format!(
            "SELECT {payload_col}, ordinal, output_blob, item_owner_json FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?"
        )
    };
    let mut row_stmt = conn.prepare_cached(&row_sql)?;
    let mut items = Vec::new();
    let mut used = 0usize;
    let mut last_kept = -1i64;

    for (item_id, _) in chosen {
        let fetched = row_stmt
            .query_row(params![session, epoch, item_id], |row| {
                let json_res = bounded_stored_json_from_row(row, "payload_json");
                let ordinal = row.get::<_, i64>("ordinal")?;
                let (blob, owner) = if previews {
                    (None, None)
                } else {
                    (
                        row.get::<_, Option<Vec<u8>>>("output_blob")?,
                        row.get::<_, Option<String>>("item_owner_json")?,
                    )
                };
                Ok((json_res, ordinal, blob, owner))
            })
            .optional()?;
        let Some((json_res, ordinal, blob, owner)) = fetched else {
            continue;
        };
        let json_str = json_res?;
        if previews {
            let mut parsed = parse_json_str(&json_str)?;
            let tail_revision = text_tail_revision(conn, session, epoch, &item_id)?;
            let revision = parsed["revision"].as_i64().unwrap_or(0).max(tail_revision);
            parsed["revision"] = json!(revision);
            let preview = journal_item_output_preview(parsed);
            let bytes = preview_page_bytes(&preview);
            if !items.is_empty() && used + bytes > ITEMS_BY_KIND_PREVIEW_PAGE_BUDGET {
                next_ordinal = Some(last_kept);
                break;
            }
            used += bytes;
            last_kept = ordinal;
            items.push(preview);
        } else {
            let (bytes, parsed_opt) = match &blob {
                None => {
                    let owner_extra = owner
                        .as_deref()
                        .filter(|s| !s.is_empty())
                        .map_or(0, |s| s.len() + 13);
                    (json_str.encode_utf16().count() + owner_extra, None)
                }
                Some(_) => {
                    let parsed = parse_json_str(&json_str)?;
                    let b = json_str.encode_utf16().count()
                        + stored_text_json_bytes(&parsed)
                        + hydrated_item_owner_wire_bytes(&parsed, owner.as_deref());
                    (b, Some(parsed))
                }
            };
            if !items.is_empty() && used + bytes > ITEMS_BY_KIND_PAGE_JSON_BUDGET {
                next_ordinal = Some(last_kept);
                break;
            }
            used += bytes;
            last_kept = ordinal;
            let val = match parsed_opt {
                Some(p) => p,
                None => parse_json_str(&json_str)?,
            };
            let hydrated = hydrate_stored_item_value(
                conn,
                session,
                epoch,
                val,
                blob.as_deref(),
                owner.as_deref(),
            )?;
            items.push(hydrated);
        }
    }

    Ok(json!({
        "kind": "items-by-kind",
        "items": items,
        "nextOrdinal": next_ordinal,
    }))
}

pub fn read_history_items(
    conn: &Connection,
    session: &str,
    epoch: &str,
    operation: &Value,
) -> Result<Value, ReadError> {
    let keys_arr = operation["keys"].as_array().ok_or_else(|| {
        ReadError::Message("journal history-items request is malformed".to_owned())
    })?;
    let openers = operation["openers"]
        .as_i64()
        .filter(|&n| n >= 0)
        .map(|n| n as usize)
        .ok_or_else(|| {
            ReadError::Message("journal history-items request is malformed".to_owned())
        })?;
    let remaining_bytes = operation["remainingBytes"]
        .as_i64()
        .filter(|&n| n >= 0 && (n as usize) <= JOURNAL_HISTORY_ITEMS_BYTES)
        .map(|n| n as usize)
        .ok_or_else(|| {
            ReadError::Message("journal history-items request is malformed".to_owned())
        })?;
    if keys_arr.is_empty()
        || keys_arr.len() > JOURNAL_KEY_BATCH_KEYS
        || openers > keys_arr.len()
        || keys_arr.iter().any(|k| !k.is_string())
    {
        return Err(ReadError::Message(
            "journal history-items request is malformed".to_owned(),
        ));
    }

    let mut items = Vec::new();
    let mut bytes = Vec::new();
    let mut used = 0usize;

    let mut removed_stmt = conn.prepare_cached(
        "SELECT EXISTS(SELECT 1 FROM journal_item_tombstones WHERE session_id=?1 AND epoch=?2 AND item_id=?3)
         OR EXISTS(SELECT 1 FROM journal_items WHERE session_id=?1 AND epoch=?2 AND item_id=?3 AND hidden=1)",
    )?;
    let mut openers_stmt = conn.prepare_cached(
        "SELECT item_id FROM journal_items
         WHERE session_id=?1 AND epoch=?2 AND hidden=0 AND opener_item_id IN (
           SELECT ?3 UNION SELECT provider_item_id FROM journal_item_aliases
           WHERE session_id=?1 AND epoch=?2 AND item_id=?3)
         ORDER BY ordinal LIMIT ?4",
    )?;

    for (index, key_val) in keys_arr.iter().enumerate() {
        let key = key_val.as_str().unwrap_or("");
        let canonical_id = canonical_item_id(conn, session, epoch, key)?;
        let item = visible_item(conn, session, epoch, &canonical_id)?;
        let opened_turn_ids = if index < openers
            && item
                .as_ref()
                .is_some_and(|it| it["body"]["kind"] == "message" && it["body"]["role"] == "user")
        {
            let rows = openers_stmt
                .query_map(
                    params![
                        session,
                        epoch,
                        &canonical_id,
                        (JOURNAL_HISTORY_ITEMS_LIMIT + 1) as i64
                    ],
                    |row| row.get::<_, String>(0),
                )?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            if rows.len() > JOURNAL_HISTORY_ITEMS_LIMIT {
                return Err(ReadError::Message("history-workspace-too-large".to_owned()));
            }
            Some(rows)
        } else {
            None
        };
        let removed: bool =
            removed_stmt.query_row(params![session, epoch, &canonical_id], |row| row.get(0))?;
        let mut entry = json!({
            "key": key,
            "canonicalItemId": canonical_id,
            "item": item,
            "removed": removed,
        });
        if let Some(opened) = opened_turn_ids {
            entry["openedTurnIds"] = json!(opened);
        }
        let size = json_bytes(&entry);
        if !items.is_empty() && used + size > JOURNAL_HISTORY_ITEMS_PAGE_ENTRY_BYTES {
            break;
        }
        if used + size > remaining_bytes {
            return Err(ReadError::Message("history-workspace-too-large".to_owned()));
        }
        used += size;
        items.push(entry);
        bytes.push(size);
    }

    Ok(json!({ "kind": "history-items", "items": items, "bytes": bytes }))
}

pub fn read_claude_history_prompts(
    conn: &Connection,
    session: &str,
    epoch: &str,
    operation: &Value,
) -> Result<Value, ReadError> {
    let target_session = req_str(operation, "sessionId")?;
    let uuids = operation["uuids"]
        .as_array()
        .ok_or_else(|| ReadError::Message("uuids must be an array".to_owned()))?;
    if uuids.len() > JOURNAL_HISTORY_ITEMS_LIMIT {
        return Err(ReadError::Message("history-workspace-too-large".to_owned()));
    }
    let wanted: HashSet<&str> = uuids.iter().filter_map(Value::as_str).collect();
    if wanted.is_empty() {
        return Ok(json!({ "kind": "claude-history-prompts", "prompts": [] }));
    }
    let mut stmt = conn.prepare_cached(
        "SELECT item_id FROM journal_items INDEXED BY journal_items_user_message
         WHERE session_id=? AND epoch=? AND hidden=0 AND kind='message' AND message_role='user'
         ORDER BY ordinal",
    )?;
    let mut rows = stmt.query(params![session, epoch])?;
    let mut prompts = Vec::new();
    while let Some(row) = rows.next()? {
        let item_id = row.get::<_, String>(0)?;
        if !matches!(parse_item_key(&item_id), Some(ParsedItemKey::Orca { .. })) {
            continue;
        }
        let uuid = claude_prompt_uuid_for_submission(target_session, &item_id);
        if wanted.contains(uuid.as_str()) {
            prompts.push(json!({ "uuid": uuid, "itemId": item_id }));
        }
    }
    Ok(json!({ "kind": "claude-history-prompts", "prompts": prompts }))
}

pub fn read_context_usage(
    conn: &Connection,
    session: &str,
    epoch: &str,
) -> Result<Value, ReadError> {
    let mut stmt = conn.prepare_cached(
        "SELECT payload_json, output_blob, item_owner_json FROM journal_items INDEXED BY journal_items_turn_marker
         WHERE session_id=? AND epoch=? AND hidden=0 AND turn_marker=1
         ORDER BY sequence DESC, ordinal DESC",
    )?;
    let mut rows = stmt.query(params![session, epoch])?;
    let mut turns = Vec::new();
    let mut used: Option<i64> = None;
    let mut used_percentage_only = false;
    let mut window: Option<i64> = None;

    while let Some(row) = rows.next()? {
        let raw = row.get::<_, String>(0)?;
        let blob = row.get::<_, Option<Vec<u8>>>(1)?;
        let owner = row.get::<_, Option<String>>(2)?;
        let item = read_stored_item(
            conn,
            session,
            epoch,
            &raw,
            blob.as_deref(),
            owner.as_deref(),
        )?;
        let seq = item["sequence"].as_i64().unwrap_or(0);
        if let Some(u) = used {
            if (used_percentage_only && seq < u) || window.is_some_and(|w| seq < u.min(w)) {
                break;
            }
        }
        let is_clear = is_context_clear(&item["body"]);
        let facts = read_turn(&item["body"]).map(|t| &t["contextUsage"]);
        if let Some(u_fact) = facts.and_then(|f| f.get("used")).filter(|v| !v.is_null()) {
            let is_pct = u_fact["kind"].as_str() == Some("percentage");
            match used {
                None => {
                    used = Some(seq);
                    used_percentage_only = is_pct;
                }
                Some(u) if seq == u => {
                    used_percentage_only = used_percentage_only && is_pct;
                }
                _ => {}
            }
        }
        if window.is_none()
            && facts
                .and_then(|f| f.get("window"))
                .is_some_and(|v| !v.is_null())
        {
            window = Some(seq);
        }
        turns.push(item);
        if is_clear {
            break;
        }
    }
    turns.reverse();
    Ok(json!({ "kind": "context-usage", "usage": latest_context_facts(&turns, 0) }))
}

pub fn read_goal_items(
    conn: &Connection,
    session: &str,
    epoch: &str,
) -> Result<Vec<Value>, ReadError> {
    let row = conn
        .query_row(
            "SELECT payload_json, output_blob, item_owner_json FROM journal_items INDEXED BY journal_items_goal_transition
             WHERE session_id=? AND epoch=? AND hidden=0 AND goal_transition=1
             ORDER BY sequence DESC, ordinal ASC LIMIT 1",
            params![session, epoch],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<Vec<u8>>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .optional()?;
    match row {
        Some((raw, blob, owner)) => Ok(vec![read_stored_item(
            conn,
            session,
            epoch,
            &raw,
            blob.as_deref(),
            owner.as_deref(),
        )?]),
        None => Ok(Vec::new()),
    }
}

pub fn read_thread_goal_source(
    conn: &Connection,
    session: &str,
    epoch: &str,
) -> Result<Value, ReadError> {
    let items = read_goal_items(conn, session, epoch)?;
    Ok(json!({ "kind": "thread-goal-source", "source": thread_goal_source(&items) }))
}

pub fn read_claude_snapshot(
    conn: &Connection,
    session: &str,
    epoch: &str,
) -> Result<Value, ReadError> {
    let canonical_by_tool_use: Vec<(String, String)> = conn
        .prepare_cached(
            "SELECT producer_parent_ref, producer_agent_id, MAX(ordinal) AS ordinal
             FROM journal_items INDEXED BY journal_items_producer_parent
             WHERE session_id=? AND epoch=? AND hidden=0 AND producer_parent_ref IS NOT NULL
             GROUP BY producer_parent_ref ORDER BY ordinal",
        )?
        .query_map(params![session, epoch], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<_>>()?;

    let attempt_by_agent: Vec<(String, i64)> = conn
        .prepare_cached(
            "SELECT producer_agent_id, MAX(producer_attempt) AS attempt
             FROM journal_items INDEXED BY journal_items_producer_attempt
             WHERE session_id=? AND epoch=? AND hidden=0 AND producer_agent_id IS NOT NULL
             GROUP BY producer_agent_id",
        )?
        .query_map(params![session, epoch], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?.max(1)))
        })?
        .collect::<rusqlite::Result<_>>()?;

    let subagents: Vec<String> = conn
        .prepare_cached(
            "SELECT name.subagent_id FROM journal_item_subagent_names name
             JOIN journal_items item ON item.session_id=name.session_id AND item.epoch=name.epoch
               AND item.item_id=name.item_id
             WHERE name.session_id=? AND name.epoch=? AND item.hidden=0
             GROUP BY name.subagent_id ORDER BY MIN(item.ordinal)",
        )?
        .query_map(params![session, epoch], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<_>>()?;

    let mut background_subagents = Vec::new();
    let mut seen_backgrounds = HashSet::new();
    let mut launch_turns = indexmap::IndexMap::new();
    {
        let mut stmt = conn.prepare_cached(
            "SELECT json_extract(block.value,'$.id'), json_extract(block.value,'$.background'),
                    json_extract(block.value,'$.run'), item.turn_item_id
             FROM (SELECT DISTINCT item_id FROM journal_item_subagent_names
               WHERE session_id=? AND epoch=?) named
             JOIN journal_items item ON item.session_id=? AND item.epoch=? AND item.item_id=named.item_id,
               json_each(item.payload_json,'$.body.blocks') block
             WHERE item.hidden=0 AND json_extract(block.value,'$.type')='subagent'
               AND EXISTS (SELECT 1 FROM journal_item_subagent_names name
                 WHERE name.session_id=item.session_id AND name.epoch=item.epoch
                   AND name.item_id=item.item_id AND name.subagent_id=json_extract(block.value,'$.id'))",
        )?;
        let mut rows = stmt.query(params![session, epoch, session, epoch])?;
        while let Some(row) = rows.next()? {
            let id = row.get::<_, String>(0)?;
            if row.get::<_, Option<i64>>(1)? == Some(1) && seen_backgrounds.insert(id.clone()) {
                background_subagents.push(id.clone());
            }
            if let Some(turn) = row.get::<_, Option<String>>(3)? {
                if !id.is_empty() {
                    launch_turns.insert(id, turn.clone());
                }
                if let Some(run) = row.get::<_, Option<String>>(2)?.filter(|id| !id.is_empty()) {
                    launch_turns.insert(run, turn);
                }
            }
        }
    }

    let mut parents_order: Vec<String> = Vec::new();
    let mut parents: HashMap<String, Vec<(Option<String>, Value)>> = HashMap::new();
    {
        let mut stmt = conn.prepare_cached(
            "SELECT placement_json FROM journal_items INDEXED BY journal_items_producer_attempt
             WHERE session_id=? AND epoch=? AND hidden=0 AND producer_agent_id IS NOT NULL
             ORDER BY ordinal",
        )?;
        let mut rows = stmt.query(params![session, epoch])?;
        while let Some(row) = rows.next()? {
            let raw = row.get::<_, String>(0)?;
            let linkage = parse_json_str(&raw)?;
            let Some(agent_id) = linkage
                .get("agentId")
                .and_then(Value::as_str)
                .map(str::to_owned)
            else {
                continue;
            };
            if linkage.get("producerKind").and_then(Value::as_str) != Some("agent") {
                continue;
            }
            let pref = linkage
                .get("providerParentRef")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let runs = parents.entry(agent_id.clone()).or_insert_with(|| {
                parents_order.push(agent_id);
                Vec::new()
            });
            runs.retain(|(k, _)| k != &pref);
            runs.push((pref, linkage));
        }
    }

    let key_prefix = claude_background_task_prefix();
    let mut key_end = key_prefix.clone();
    if let Some(last) = key_end.pop() {
        if let Some(next_ch) = char::from_u32(last as u32 + 1) {
            key_end.push(next_ch);
        }
    }
    let mut bg_order: Vec<String> = Vec::new();
    let mut bg_map: HashMap<String, BackgroundTaskEntry> = HashMap::new();
    {
        let mut stmt = conn.prepare_cached(
            "SELECT item.item_id, item.placement_json,
               json_extract(block.value,'$.taskId') AS task_id,
               json_extract(block.value,'$.parentToolUseId') AS tool_use_id, item.turn_item_id
             FROM journal_items item, json_each(item.payload_json,'$.body.blocks') block
             WHERE item.session_id=? AND item.epoch=? AND item.hidden=0
               AND item.item_id>=? AND item.item_id<? AND item.kind='message'
               AND json_extract(block.value,'$.type')='background-task'
             ORDER BY item.ordinal, CAST(block.key AS INTEGER)",
        )?;
        let mut rows = stmt.query(params![session, epoch, key_prefix, key_end])?;
        while let Some(row) = rows.next()? {
            let item_id = row.get::<_, String>(0)?;
            let placement_raw = row.get::<_, String>(1)?;
            let task_id = row.get::<_, String>(2)?;
            let tool_use_id = row.get::<_, Option<String>>(3)?;
            let linkage = parse_json_str(&placement_raw)?;
            let entry = bg_map.entry(task_id.clone()).or_insert_with(|| {
                bg_order.push(task_id.clone());
                BackgroundTaskEntry::default()
            });
            if let Some(turn) = row.get::<_, Option<String>>(4)? {
                if !is_orca_worker_launch(conn, session, epoch, &turn, tool_use_id.as_deref())? {
                    for key in std::iter::once(&task_id).chain(tool_use_id.iter()) {
                        if !key.is_empty() {
                            launch_turns.insert(key.clone(), turn.clone());
                        }
                    }
                }
            }
            index_bg_task(entry, &item_id, &task_id, tool_use_id, linkage);
        }
    }

    let mut launch_origins = Vec::with_capacity(launch_turns.len());
    if !launch_turns.is_empty() {
        let mut read_origin = conn.prepare_cached(
            "SELECT json_extract(payload_json,'$.body.originTurnItemId') FROM journal_items
             WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0",
        )?;
        let mut roots = HashMap::new();
        for (key, turn) in launch_turns {
            let root = if let Some(root) = roots.get(&turn) {
                root
            } else {
                let origin = read_origin
                    .query_row(params![session, epoch, &turn], |row| {
                        row.get::<_, Option<String>>(0)
                    })
                    .optional()?
                    .flatten()
                    .filter(|origin| !origin.is_empty())
                    .unwrap_or_else(|| turn.clone());
                roots.entry(turn).or_insert(origin)
            };
            launch_origins.push((key, root.clone()));
        }
    }

    let parents_json: Vec<Value> = parents_order
        .into_iter()
        .map(|id| {
            let runs = parents.remove(&id).unwrap_or_default();
            let run_pairs: Vec<Value> = runs.into_iter().map(|(k, v)| json!([k, v])).collect();
            json!([id, run_pairs])
        })
        .collect();
    let backgrounds_json: Vec<Value> = bg_order
        .into_iter()
        .map(|id| {
            let entry = bg_map.remove(&id).unwrap_or_default();
            json!([id, entry.into_json()])
        })
        .collect();

    let goal_items = read_goal_items(conn, session, epoch)?;
    let thread_goal = thread_goal_source(&goal_items);

    Ok(json!({
        "kind": "claude-snapshot",
        "snapshot": {
            "canonicalByToolUse": canonical_by_tool_use,
            "attemptByAgent": attempt_by_agent,
            "subagents": subagents,
            "backgroundSubagents": background_subagents,
            "launchOriginByKey": launch_origins,
            "parents": parents_json,
            "backgrounds": backgrounds_json,
            "threadGoal": thread_goal,
        }
    }))
}

fn is_orca_worker_launch(
    conn: &Connection,
    session: &str,
    epoch: &str,
    turn: &str,
    tool_use: Option<&str>,
) -> Result<bool, ReadError> {
    let (
        Some(tool_use),
        Some(ParsedItemKey::Legacy {
            agent, session_id, ..
        }),
    ) = (tool_use.filter(|id| !id.is_empty()), parse_item_key(turn))
    else {
        return Ok(false);
    };
    if agent != "claude" {
        return Ok(false);
    }
    let key = submission_key(&format!("claude-tool:{session_id}:{tool_use}"));
    let tool = conn.prepare_cached(
        "SELECT json_extract(payload_json,'$.body.name'), json_extract(payload_json,'$.body.input')
         FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0",
    )?.query_row(params![session, epoch, key], |row| {
        Ok((row.get::<_, Option<String>>(0)?, row.get_ref(1)?.as_str().ok().map(str::to_owned)))
    }).optional()?;
    let Some((Some(name), Some(input))) = tool else {
        return Ok(false);
    };
    if !name.eq_ignore_ascii_case("bash") {
        return Ok(false);
    }
    static TOKEN: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r#"&&|\|\||[;\n|]|(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s"'&|;\n])+"#).unwrap()
    });
    static ASSIGNMENT: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"^[A-Za-z_](?-u:\w)*=").unwrap());
    static ORCA: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(
            r"(?i)^(?:orca(?:-[a-z0-9-]+)?(?:\.(?:cmd|exe))?|\$\{?ORCA_CLI_COMMAND\}?)$",
        )
        .unwrap()
    });
    let input = serde_json::from_str::<Value>(&input).unwrap_or(Value::Null);
    let Some(command) = input["command"].as_str() else {
        return Ok(false);
    };
    let separator = |part| matches!(part, "&&" | "||" | ";" | "\n" | "|");
    let mut parts = TOKEN
        .find_iter(command)
        .map(|token| token.as_str())
        .peekable();
    while let Some(part) = parts.next() {
        if separator(part) || ASSIGNMENT.is_match(part) {
            continue;
        }
        let basename = part.strip_prefix(['\'', '"']).unwrap_or(part);
        let basename = basename
            .strip_suffix(['\'', '"'])
            .unwrap_or(basename)
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or_default();
        if (part == r#""${ORCA_CLI_COMMAND:-orca}""# || ORCA.is_match(basename))
            && parts.peek() == Some(&"orchestration")
        {
            parts.next();
            if parts.peek() == Some(&"worker-start") {
                return Ok(true);
            }
        }
        while parts.next_if(|part| !separator(part)).is_some() {}
    }
    Ok(false)
}

#[derive(Default)]
struct BackgroundTaskEntry {
    latest: Option<(u64, Value)>,
    unresolved: Option<(u64, Value)>,
    alias_order: Vec<String>,
    aliases: HashMap<String, (u64, Value)>,
}

impl BackgroundTaskEntry {
    fn into_json(mut self) -> Value {
        let mut obj = Map::new();
        if let Some((_, d)) = self.latest {
            obj.insert("latest".to_owned(), d);
        }
        if let Some((_, d)) = self.unresolved {
            obj.insert("unresolved".to_owned(), d);
        }
        let aliases: Vec<Value> = self
            .alias_order
            .into_iter()
            .filter_map(|k| self.aliases.remove(&k).map(|(_, v)| json!([k, v])))
            .collect();
        obj.insert("aliases".to_owned(), Value::Array(aliases));
        Value::Object(obj)
    }
}

fn index_bg_task(
    entry: &mut BackgroundTaskEntry,
    item_id: &str,
    task_id: &str,
    tool_use_id: Option<String>,
    linkage: Value,
) {
    let Some(ParsedItemKey::Orca { client_message_id }) = parse_item_key(item_id) else {
        return;
    };
    let base = format!("claude-background-task:{task_id}");
    let generation = if client_message_id == base {
        1u64
    } else if let Some(rest) = client_message_id.strip_prefix(&format!("{base}#")) {
        let Ok(g) = rest.parse::<u64>() else {
            return;
        };
        if g < 1 {
            return;
        }
        g
    } else {
        return;
    };
    let mut descriptor = json!({
        "identity": { "provider": "orca", "clientMessageId": client_message_id },
        "generation": generation,
        "linkage": linkage,
    });
    if let Some(ref tu) = tool_use_id {
        descriptor["toolUseId"] = Value::String(tu.clone());
    }
    if entry.latest.as_ref().is_none_or(|(g, _)| generation >= *g) {
        entry.latest = Some((generation, descriptor.clone()));
    }
    match tool_use_id {
        None => {
            if entry
                .unresolved
                .as_ref()
                .is_none_or(|(g, _)| generation >= *g)
            {
                entry.unresolved = Some((generation, descriptor));
            }
        }
        Some(tu) => {
            if let Some((g, prev)) = entry.aliases.get_mut(&tu) {
                if generation >= *g {
                    *g = generation;
                    *prev = descriptor;
                }
            } else {
                entry.alias_order.push(tu.clone());
                entry.aliases.insert(tu, (generation, descriptor));
            }
        }
    }
}

pub fn read_named_turn(
    conn: &Connection,
    session: &str,
    epoch: &str,
    turn_id: &str,
) -> Result<Value, ReadError> {
    let item_id: Option<String> = conn
        .query_row(
            "SELECT item_id FROM journal_items INDEXED BY journal_items_named_turn
             WHERE session_id=? AND epoch=? AND turn_id=? AND hidden=0
             ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1",
            params![session, epoch, turn_id],
            |row| row.get(0),
        )
        .optional()?;
    let removed: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM journal_removed_turns WHERE session_id=? AND epoch=? AND turn_id=?)",
        params![session, epoch, turn_id],
        |row| row.get(0),
    )?;
    let scope = match item_id {
        Some(id) => json!({ "kind": "turn", "turnItemId": id }),
        None => Value::Null,
    };
    Ok(json!({ "kind": "named-turn", "turn": { "scope": scope, "removed": removed } }))
}

pub fn read_message_options(
    conn: &Connection,
    session: &str,
    epoch: &str,
    client_message_id: &str,
) -> Result<Value, ReadError> {
    let item = visible_item(conn, session, epoch, &submission_key(client_message_id))?;
    let ordinary_message = item
        .as_ref()
        .is_some_and(|it| it["body"]["kind"] == "message" && it["body"].get("command").is_none());
    let newest_turn = newest_turn_or_clear(conn, session, epoch)?;
    let running_turn = newest_turn
        .as_ref()
        .and_then(|it| read_turn(&it["body"]))
        .is_some_and(|t| t["state"] == "running");
    Ok(json!({
        "kind": "message-options",
        "options": { "ordinaryMessage": ordinary_message, "runningTurn": running_turn }
    }))
}

pub fn newest_turn_or_clear(
    conn: &Connection,
    session: &str,
    epoch: &str,
) -> Result<Option<Value>, ReadError> {
    let mut stmt = conn.prepare_cached(
        "SELECT payload_json, output_blob, item_owner_json FROM journal_items INDEXED BY journal_items_turn_marker
         WHERE session_id=? AND epoch=? AND hidden=0 AND turn_marker=1
         ORDER BY sequence DESC, sequence_index DESC",
    )?;
    let mut rows = stmt.query(params![session, epoch])?;
    let mut newest: Option<(i64, i64, String, Value)> = None;
    while let Some(row) = rows.next()? {
        let raw = row.get::<_, String>(0)?;
        let blob = row.get::<_, Option<Vec<u8>>>(1)?;
        let owner = row.get::<_, Option<String>>(2)?;
        let item = read_stored_item(
            conn,
            session,
            epoch,
            &raw,
            blob.as_deref(),
            owner.as_deref(),
        )?;
        let seq = item["sequence"].as_i64().unwrap_or(0);
        let seq_idx = item["sequenceIndex"].as_i64().unwrap_or(0);
        let item_id = item["itemId"].as_str().unwrap_or("").to_owned();
        if let Some((n_seq, n_idx, _, _)) = &newest {
            if seq != *n_seq || seq_idx != *n_idx {
                break;
            }
        }
        if newest
            .as_ref()
            .is_none_or(|(_, _, n_id, _)| item_id.as_str() > n_id.as_str())
        {
            newest = Some((seq, seq_idx, item_id, item));
        }
    }
    Ok(newest.map(|(_, _, _, it)| it))
}

pub fn read_latest_prompt(
    conn: &Connection,
    session: &str,
    epoch: &str,
) -> Result<Value, ReadError> {
    let row = conn
        .query_row(
            "SELECT payload_json, output_blob, item_owner_json FROM journal_items
             WHERE session_id=? AND epoch=? AND hidden=0 AND prompt=1
             ORDER BY sequence DESC, ordinal DESC LIMIT 1",
            params![session, epoch],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<Vec<u8>>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .optional()?;
    let prompt = match row {
        Some((raw, blob, owner)) => {
            let item = read_stored_item(
                conn,
                session,
                epoch,
                &raw,
                blob.as_deref(),
                owner.as_deref(),
            )?;
            latest_structured_prompt(&[item])
        }
        None => String::new(),
    };
    Ok(json!({ "kind": "latest-prompt", "prompt": prompt }))
}

pub fn read_outgrown_child(
    conn: &Connection,
    session: &str,
    epoch: &str,
    input: &Value,
) -> Result<Value, ReadError> {
    let fence = req_i64(input, "fence")?;
    let next_client_message_id = input["nextClientMessageId"].as_str();
    let signed_out: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM journal_submission_attempts
           WHERE session_id=?1 AND epoch=?2 AND current=1 AND signed_out=1 AND dispatch_fence=?3)
         OR EXISTS(SELECT 1 FROM journal_items
           WHERE session_id=?1 AND epoch=?2 AND hidden=0 AND root=1 AND signed_out=1
             AND COALESCE(execution_owner,owner_fence)=?3)",
        params![session, epoch, fence],
        |row| row.get(0),
    )?;
    let newest_turn_item = newest_turn_or_clear(conn, session, epoch)?;
    let newest_turn = newest_turn_item
        .as_ref()
        .and_then(|it| read_turn(&it["body"]));
    let usage_limited = match (&newest_turn_item, newest_turn) {
        (Some(it), Some(t)) if turn_outcome(t) == Some("failure") => {
            let turn_item_id = it["itemId"].as_str().unwrap_or("");
            conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM journal_items INDEXED BY journal_items_stop_turn
                 WHERE session_id=?1 AND epoch=?2 AND hidden=0 AND root=1 AND kind='status' AND turn_item_id=?3
                   AND COALESCE(execution_owner,owner_fence)=?4
                   AND json_extract(payload_json,'$.body.failure.kind')='usageLimitReached')",
                params![session, epoch, turn_item_id, fence],
                |row| row.get::<_, bool>(0),
            )?
        }
        _ => false,
    };
    let next_message = match next_client_message_id {
        None => Value::Null,
        Some(id) => {
            let item = visible_item(conn, session, epoch, &submission_key(id))?;
            match item {
                Some(it) if it["body"]["kind"] == "message" => it["body"].clone(),
                _ => Value::Null,
            }
        }
    };
    let mut child = json!({
        "signedOut": signed_out,
        "usageLimited": usage_limited,
        "nextMessage": next_message,
    });
    if let Some(completed_at) = newest_turn
        .and_then(|t| t.get("completedAt"))
        .filter(|v| !v.is_null())
    {
        child["newestTurnCompletedAt"] = completed_at.clone();
    }
    Ok(json!({ "kind": "outgrown-child", "child": child }))
}

fn source_placement(item_id: &str, original: &Value, handover: &Value) -> Value {
    if handover.is_object() {
        let mut obj = json!({
            "itemId": item_id,
            "revision": 0,
            "sequence": handover["sequence"],
            "observedAt": handover["at"],
            "turnScope": { "kind": "thread" },
        });
        if handover["recovered"].as_bool() == Some(true) {
            obj["recovered"] = Value::Bool(true);
            obj["recoveredAt"] = handover["at"].clone();
        }
        for k in [
            "agentId",
            "parentAgentId",
            "providerParentRef",
            "producerKind",
            "attempt",
        ] {
            if let Some(v) = original.get(k) {
                obj[k] = v.clone();
            }
        }
        obj
    } else {
        original.clone()
    }
}

pub fn read_history_source_items(
    conn: &Connection,
    session: &str,
    epoch: &str,
    operation: &Value,
) -> Result<Value, ReadError> {
    let ids = operation["clientMessageIds"]
        .as_array()
        .ok_or_else(|| ReadError::Message("clientMessageIds must be an array".to_owned()))?;
    if ids.len() > 128 {
        return Err(ReadError::Message(
            "journal source read exceeds its batch bound".to_owned(),
        ));
    }
    let items = read_source_items_slice(conn, session, epoch, ids)?;
    Ok(json!({ "kind": "history-source-items", "items": items }))
}

pub fn read_source_items_slice(
    conn: &Connection,
    session: &str,
    epoch: &str,
    ids: &[Value],
) -> Result<Vec<Value>, ReadError> {
    let mut items = Vec::new();
    let vis_sql = format!(
        "SELECT {}, item_owner_json FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0",
        bounded_stored_json_sql("payload_json", "payload_json", None, None)
    );
    let mut vis_stmt = conn.prepare_cached(&vis_sql)?;
    let mut owner_stmt = conn.prepare_cached(
        "SELECT attempt_sequence,attempt_index,facts_json
         FROM journal_submission_attempts WHERE session_id=? AND epoch=? AND message_id=?
         ORDER BY attempt_sequence DESC,attempt_index DESC LIMIT 1",
    )?;
    let mut adm_stmt = conn.prepare_cached(
        "SELECT admission_body_json FROM journal_submission_attempts
         WHERE session_id=? AND epoch=? AND message_id=? AND attempt_sequence=? AND attempt_index=?",
    )?;
    let mut card_stmt = conn.prepare_cached(
        "SELECT payload_json, item_owner_json FROM journal_queue_cards
         WHERE session_id=? AND epoch=? AND message_id=?",
    )?;

    for id_val in ids {
        let Some(id) = id_val.as_str() else {
            continue;
        };
        let item_id = submission_key(id);
        let vis = vis_stmt
            .query_row(params![session, epoch, &item_id], |row| {
                Ok((
                    bounded_stored_json_from_row(row, "payload_json"),
                    row.get::<_, Option<String>>("item_owner_json")?,
                ))
            })
            .optional()?;
        if let Some((json_res, owner)) = vis {
            let parsed = parse_json_str(&json_res?)?;
            items.push(hydrate_item_owner(parsed, owner.as_deref()));
            continue;
        }
        let owner = owner_stmt
            .query_row(params![session, epoch, id], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .optional()?;
        if let Some((att_seq, att_idx, facts_raw)) = owner {
            let facts = parse_json_str(&facts_raw)?;
            let placement = &facts["admission"]["sourcePlacement"];
            if placement.is_object() {
                let adm_raw: Option<String> = adm_stmt
                    .query_row(params![session, epoch, id, att_seq, att_idx], |row| {
                        row.get(0)
                    })?;
                let Some(body_raw) = adm_raw else {
                    return Err(ReadError::Message(
                        "retained journal source has no owned admission body".to_owned(),
                    ));
                };
                let body = parse_json_str(&body_raw)?;
                let mut item = source_placement(&item_id, placement, &facts["handover"]);
                item["body"] = body;
                items.push(item);
                continue;
            }
        }
        let card = card_stmt
            .query_row(params![session, epoch, id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
            })
            .optional()?;
        if let Some((card_raw, owner_json)) = card {
            let card_val = parse_json_str(&card_raw)?;
            let body =
                hydrate_message_body_owner_val(card_val["body"].clone(), owner_json.as_deref());
            let seq = card_val["queuedAt"]["sequence"].as_i64().unwrap_or(0);
            items.push(json!({
                "itemId": item_id,
                "revision": 0,
                "body": body,
                "sequence": seq,
                "observedAt": 0,
                "turnScope": { "kind": "thread" },
            }));
        }
    }
    Ok(items)
}

pub fn read_saved_content(
    conn: &Connection,
    session: &str,
    epoch: &str,
) -> Result<Value, ReadError> {
    let mut stmt = conn.prepare_cached(
        "SELECT item.item_id, send.dispatch_state,
           json_extract(send.payload_json,'$.handoverRecorded') AS handover,
           json_extract(send.payload_json,'$.handedOverAt') AS handed_over_at
         FROM journal_items item INDEXED BY journal_items_kind
         LEFT JOIN journal_submission_attempts send ON send.session_id=item.session_id AND send.epoch=item.epoch
           AND send.item_id=item.item_id AND send.current=1
         WHERE item.session_id=? AND item.epoch=? AND item.hidden=0 AND item.kind='message'
           AND item.message_role IN ('user','assistant')",
    )?;
    let mut rows = stmt.query(params![session, epoch])?;
    let mut uncertain = false;
    while let Some(row) = rows.next()? {
        let item_id = row.get::<_, String>(0)?;
        let dispatch_state = row.get::<_, Option<String>>(1)?;
        let handover = row.get::<_, Option<i64>>(2)?;
        let handed_over_at = row.get::<_, Option<f64>>(3)?;
        let non_orca =
            parse_item_key(&item_id).is_some_and(|k| !matches!(k, ParsedItemKey::Orca { .. }));
        if dispatch_state.as_deref() == Some("accepted") || non_orca {
            return Ok(json!({ "kind": "saved-content", "content": "content" }));
        }
        let is_uncertain = dispatch_state.is_none()
            || dispatch_state.as_deref() == Some("unknown")
            || (dispatch_state.as_deref() == Some("pending")
                && (handover.unwrap_or(0) == 0 || handed_over_at.is_some()));
        uncertain = uncertain || is_uncertain;
    }
    Ok(json!({
        "kind": "saved-content",
        "content": if uncertain { "uncertain" } else { "empty" }
    }))
}

pub fn read_fork_boundary(
    conn: &Connection,
    session: &str,
    epoch: &str,
    operation: &Value,
) -> Result<Value, ReadError> {
    let item_id = req_str(operation, "itemId")?;
    let inherited_anchor = operation["inheritedAnchor"].as_str();
    let compare_submissions = operation["compareSubmissions"].as_bool() == Some(true);
    let cursor = context_head(conn, session, epoch)?;
    let floor: i64 = conn
        .query_row(
            "SELECT MAX(sequence) FROM journal_items INDEXED BY journal_items_context_clear
             WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1",
            params![session, epoch],
            |row| row.get::<_, Option<i64>>(0),
        )?
        .unwrap_or(0);

    let selected = conn
        .query_row(
            "SELECT item_id,sequence,sequence_index,ordinal,placement_json,revision,turn_item_id
             FROM journal_items
             WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0 AND root=1
               AND kind='message' AND message_role='assistant' AND sequence>?",
            params![session, epoch, item_id, floor],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, Option<String>>(6)?,
                ))
            },
        )
        .optional()?;

    let mut retained: HashMap<String, ((i64, i64, i64), Value)> = HashMap::new();
    let retain_placement = |retained: &mut HashMap<String, ((i64, i64, i64), Value)>,
                            seq: i64,
                            seq_idx: i64,
                            ord: i64,
                            placement_raw: Option<&str>,
                            rev: i64,
                            role: &str|
     -> Result<(), ReadError> {
        let mut item = placement_raw
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
            .filter(|v| v.is_object())
            .ok_or_else(|| ReadError::Message("Invalid journal projection value".to_owned()))?;
        item["sequence"] = json!(seq);
        item["revision"] = json!(rev);
        item["body"] = json!({ "kind": "message", "role": role, "blocks": [] });
        let id = item["itemId"].as_str().unwrap_or("").to_owned();
        retained.insert(id, ((seq, seq_idx, ord), item));
        Ok(())
    };
    let retain_payload = |retained: &mut HashMap<String, ((i64, i64, i64), Value)>,
                          seq: i64,
                          seq_idx: i64,
                          ord: i64,
                          payload_raw: &str|
     -> Result<(), ReadError> {
        let item = read_stored_item(conn, session, epoch, payload_raw, None, None)?;
        let id = item["itemId"].as_str().unwrap_or("").to_owned();
        retained.insert(id, ((seq, seq_idx, ord), item));
        Ok(())
    };

    if let Some((_, seq, seq_idx, ord, placement_raw, rev, turn_item_id)) = selected {
        retain_placement(
            &mut retained,
            seq,
            seq_idx,
            ord,
            placement_raw.as_deref(),
            rev,
            "assistant",
        )?;
        if let Some(ref tid) = turn_item_id {
            if let Some((r_seq, r_idx, r_ord, r_payload)) = conn
                .query_row(
                    "SELECT sequence,sequence_index,ordinal,payload_json FROM journal_items
                     WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0 AND sequence>?",
                    params![session, epoch, tid, floor],
                    |row| {
                        Ok((
                            row.get::<_, i64>(0)?,
                            row.get::<_, i64>(1)?,
                            row.get::<_, i64>(2)?,
                            row.get::<_, String>(3)?,
                        ))
                    },
                )
                .optional()?
            {
                retain_payload(&mut retained, r_seq, r_idx, r_ord, &r_payload)?;
            }
        }
        let next = conn
            .query_row(
                "SELECT sequence,sequence_index,ordinal,placement_json,revision,
                   CASE WHEN turn_marker=1 THEN payload_json END AS payload_json
                 FROM journal_items INDEXED BY journal_items_root_position
                 WHERE session_id=? AND epoch=? AND hidden=0 AND root=1
                   AND (sequence,sequence_index,ordinal)>(?,?,?)
                   AND ((turn_marker=1 AND item_id<>?) OR (kind='message' AND message_role='user'
                     AND (turn_scope_kind IS NULL OR turn_scope_kind<>'turn')
                     AND NOT EXISTS(SELECT 1 FROM json_each(payload_json,'$.body.blocks') block
                       WHERE json_extract(block.value,'$.type')='tool-result')))
                 ORDER BY sequence,sequence_index,ordinal LIMIT 1",
                params![
                    session,
                    epoch,
                    seq,
                    seq_idx,
                    ord,
                    turn_item_id.as_deref().unwrap_or("")
                ],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, i64>(4)?,
                        row.get::<_, Option<String>>(5)?,
                    ))
                },
            )
            .optional()?;
        if let Some((n_seq, n_idx, n_ord, n_place, n_rev, n_payload)) = next {
            if let Some(raw) = n_payload {
                retain_payload(&mut retained, n_seq, n_idx, n_ord, &raw)?;
            } else {
                retain_placement(
                    &mut retained,
                    n_seq,
                    n_idx,
                    n_ord,
                    n_place.as_deref(),
                    n_rev,
                    "user",
                )?;
            }
        }
        if let Some(anchor_id) = inherited_anchor {
            if !retained.contains_key(anchor_id) {
                if let Some((a_seq, a_idx, a_ord, a_rev, a_place)) = conn
                    .query_row(
                        "SELECT sequence,sequence_index,ordinal,revision,placement_json
                         FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0 AND sequence>?",
                        params![session, epoch, anchor_id, floor],
                        |row| {
                            Ok((
                                row.get::<_, i64>(0)?,
                                row.get::<_, i64>(1)?,
                                row.get::<_, i64>(2)?,
                                row.get::<_, i64>(3)?,
                                row.get::<_, Option<String>>(4)?,
                            ))
                        },
                    )
                    .optional()?
                {
                    retain_placement(
                        &mut retained,
                        a_seq,
                        a_idx,
                        a_ord,
                        a_place.as_deref(),
                        a_rev,
                        "assistant",
                    )?;
                }
            }
        }
    }

    let mut keys = Vec::new();
    let mut key_set = HashSet::new();
    for (_, item) in retained.values() {
        if let Some(id) = item["itemId"].as_str() {
            if key_set.insert(id.to_owned()) {
                keys.push(id.to_owned());
            }
        }
        if let Some(opener) = read_turn(&item["body"]).and_then(|t| t["userItemId"].as_str()) {
            if key_set.insert(opener.to_owned()) {
                keys.push(opener.to_owned());
            }
        }
    }
    let keys_json = serde_json::to_string(&keys).unwrap_or_else(|_| "[]".to_owned());
    let submissions: Vec<Value> = conn
        .prepare_cached(
            "SELECT send.payload_json FROM json_each(?) wanted
             CROSS JOIN journal_submission_attempts send
             WHERE send.session_id=? AND send.epoch=? AND send.current=1 AND send.item_id=wanted.value
             ORDER BY send.ordinal",
        )?
        .query_map(params![keys_json, session, epoch], |row| row.get::<_, String>(0))?
        .map(|r| parse_json_str(&r?))
        .collect::<Result<_, _>>()?;

    let submissions_token = if compare_submissions {
        let rev: i64 = conn.query_row(
            "SELECT submissions_revision FROM journal_chat_state WHERE session_id=? AND epoch=?",
            params![session, epoch],
            |row| row.get(0),
        )?;
        Some(json!([epoch, rev]).to_string())
    } else {
        None
    };

    let mut sorted_items: Vec<((i64, i64, i64), Value)> = retained.into_values().collect();
    sorted_items.sort_by_key(|(pos, _)| *pos);
    let items: Vec<Value> = sorted_items.into_iter().map(|(_, it)| it).collect();

    Ok(json!({
        "kind": "fork-boundary",
        "boundary": {
            "snapshot": {
                "sessionId": session,
                "cursor": cursor,
                "submissions": submissions,
                "items": items,
            },
            "submissionsToken": submissions_token,
        }
    }))
}

pub fn read_fork_marker_group(
    conn: &Connection,
    session: &str,
    epoch: &str,
    operation: &Value,
) -> Result<Value, ReadError> {
    let (last_seq, boundary_val): (i64, i64) = conn.query_row(
        "SELECT last_sequence,context_boundary FROM journal_chat_state WHERE session_id=? AND epoch=?",
        params![session, epoch],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let boundary = &operation["boundary"];
    let anchor_seq: Option<i64> = if boundary["kind"].as_str() == Some("item") {
        let anchor_id = req_str(boundary, "itemId")?;
        conn.query_row(
            "SELECT sequence FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0",
            params![session, epoch, anchor_id],
            |row| row.get(0),
        )
        .optional()?
    } else {
        Some(0)
    };
    let mut seqs = Vec::new();
    let mut seq_set = HashSet::new();
    if let Some(s) = anchor_seq {
        if seq_set.insert(s) {
            seqs.push(s);
        }
    }
    if let Some(prev) = operation["previousSequence"].as_i64() {
        if seq_set.insert(prev) {
            seqs.push(prev);
        }
    }
    let seqs_json = serde_json::to_string(&seqs).unwrap_or_else(|_| "[]".to_owned());
    let sql = format!(
        "SELECT item.item_id, item.wire_version, item.wire_json, item.item_owner_json, {}
         FROM json_each(?) wanted
         CROSS JOIN journal_items item INDEXED BY journal_items_visible_position
         WHERE item.session_id=? AND item.epoch=? AND item.hidden=0 AND item.sequence=wanted.value
         ORDER BY item.sequence, item.sequence_index, item.ordinal",
        bounded_stored_json_sql(
            "item.payload_json",
            "payload_json",
            None,
            Some("item.payload_json")
        )
    );
    let mut rows_data = Vec::new();
    let mut item_ids = Vec::new();
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut rows = stmt.query(params![seqs_json, session, epoch])?;
    while let Some(row) = rows.next()? {
        let item_id = row.get::<_, String>(0)?;
        let wire_version = row.get::<_, Option<i64>>(1)?;
        let wire_json = row.get::<_, Option<String>>(2)?;
        let owner_json = row.get::<_, Option<String>>(3)?;
        let payload_raw = bounded_stored_json_from_row(row, "payload_json")?;
        item_ids.push(item_id);
        rows_data.push((wire_version, wire_json, owner_json, payload_raw));
    }
    let states = read_journal_domain_stop_states(conn, session, epoch, &item_ids)?;
    let mut items = Vec::with_capacity(rows_data.len());
    for (wire_version, wire_json, owner_json, payload_raw) in rows_data {
        let parsed = parse_json_str(&payload_raw)?;
        let hydrated =
            hydrate_stored_item_value(conn, session, epoch, parsed, None, owner_json.as_deref())?;
        let turn_state = display_turn_state(&hydrated, &states);
        items.push(resolve_journal_domain_display(
            hydrated,
            wire_version,
            wire_json.as_deref(),
            turn_state,
        ));
    }
    Ok(json!({
        "kind": "fork-marker-group",
        "snapshot": {
            "sessionId": session,
            "cursor": { "epoch": context_epoch(epoch, boundary_val), "sequence": last_seq },
            "items": items,
            "submissions": [],
        }
    }))
}

pub fn read_client_items(
    conn: &Connection,
    session: &str,
    epoch: &str,
    ids: &[String],
) -> Result<Vec<Value>, ReadError> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut seen = HashSet::new();
    let wanted: Vec<String> = ids
        .iter()
        .filter(|id| seen.insert((*id).clone()))
        .cloned()
        .collect();
    let wanted_json = serde_json::to_string(&wanted).unwrap_or_else(|_| "[]".to_owned());

    let current_cond = format!("item.wire_version={AGENT_SESSION_ITEM_WIRE_VERSION}");
    let comp_cond = format!("item.wire_version={JOURNAL_COMPRESSED_WIRE_VERSION}");
    let has_comp = format!("({comp_cond} AND item.wire_blob IS NOT NULL)");
    let expr = format!(
        "CASE WHEN {current_cond} THEN COALESCE(item.wire_json,item.payload_json)
              WHEN {has_comp} THEN NULL
              ELSE item.payload_json END"
    );
    let bytes_expr = format!(
        "CASE WHEN {current_cond} THEN COALESCE(octet_length(item.wire_json),octet_length(item.payload_json))
              WHEN {has_comp} THEN 0
              ELSE octet_length(item.payload_json) END"
    );
    let sql = format!(
        "SELECT item.item_id, item.wire_version, {},
           CASE WHEN {current_cond} THEN COALESCE(item.wire_bytes,octet_length(item.payload_json))
                WHEN {comp_cond} THEN item.wire_bytes END AS client_bytes,
           CASE WHEN ({current_cond} AND item.wire_json IS NOT NULL) OR {has_comp} THEN NULL
                ELSE item.output_blob END AS output_blob,
           CASE WHEN {comp_cond} THEN item.wire_blob END AS wire_blob,
           item.item_owner_json
         FROM json_each(?) wanted
         CROSS JOIN journal_items item
         WHERE item.session_id=? AND item.epoch=? AND item.item_id=wanted.value AND item.hidden=0",
        bounded_stored_json_sql(
            &expr,
            "client_json",
            Some(&bytes_expr),
            Some("item.payload_json")
        )
    );

    let mut stmt = conn.prepare_cached(&sql)?;
    let mut rows = stmt.query(params![wanted_json, session, epoch])?;
    let mut states: Option<HashMap<String, String>> = None;
    let mut forms: HashMap<String, Value> = HashMap::new();

    while let Some(row) = rows.next()? {
        let item_id = row.get::<_, String>("item_id")?;
        let wire_version = row.get::<_, Option<i64>>("wire_version")?;
        let client_bytes = row.get::<_, Option<i64>>("client_bytes")?;
        let output_blob = row.get::<_, Option<Vec<u8>>>("output_blob")?;
        let wire_blob = row.get::<_, Option<Vec<u8>>>("wire_blob")?;
        let owner_json = row.get::<_, Option<String>>("item_owner_json")?;
        let client_json_opt = match row.get_ref("client_json")? {
            ValueRef::Text(b) => Some(String::from_utf8_lossy(b).into_owned()),
            _ => None,
        };
        let client_json_bytes = match row.get_ref("client_json_bytes")? {
            ValueRef::Integer(i) => Some(i as usize),
            _ => None,
        };

        if wire_version != Some(AGENT_SESSION_ITEM_WIRE_VERSION)
            && wire_version != Some(JOURNAL_COMPRESSED_WIRE_VERSION)
            && states.is_none()
        {
            states = Some(read_journal_domain_stop_states(
                conn, session, epoch, &wanted,
            )?);
        }

        if wire_version == Some(JOURNAL_COMPRESSED_WIRE_VERSION) {
            if let (Some(wb), Some(cb)) = (wire_blob.as_deref(), client_bytes) {
                if let Some(wire_json) = decompress_wire_blob(wb, cb.max(0) as usize) {
                    let parsed = parse_json_str(&wire_json)?;
                    let hydrated = hydrate_item_owner(parsed, owner_json.as_deref());
                    forms.insert(item_id, hydrated);
                    continue;
                }
            }
            let (fallback_json, fallback_blob) = if let Some(cj) = client_json_opt {
                (cj, output_blob)
            } else {
                let fb_sql = format!(
                    "SELECT {}, output_blob FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0",
                    bounded_stored_json_sql("payload_json", "payload_json", None, Some("payload_json"))
                );
                let fb = conn
                    .query_row(&fb_sql, params![session, epoch, &item_id], |r| {
                        Ok((
                            bounded_stored_json_from_row(r, "payload_json"),
                            r.get::<_, Option<Vec<u8>>>("output_blob")?,
                        ))
                    })
                    .optional()?;
                match fb {
                    Some((res, b)) => (res?, b),
                    None => ("{}".to_owned(), None),
                }
            };
            let full = read_stored_item(
                conn,
                session,
                epoch,
                &fallback_json,
                fallback_blob.as_deref(),
                owner_json.as_deref(),
            )?;
            let (wired, _) = agent_journal_item_for_wire(&full);
            forms.insert(item_id, wired);
            continue;
        }

        if client_json_opt.is_none() {
            if let Some(b) = client_json_bytes {
                if b > crate::journal_item::JOURNAL_READER_REPLY_BYTE_LIMIT {
                    return Err(ReadError::Message(format!(
                        "journal stored item ({b} bytes) exceeds {} bytes",
                        crate::journal_item::JOURNAL_READER_REPLY_BYTE_LIMIT
                    )));
                }
            }
        }
        let client_json = client_json_opt.ok_or_else(|| {
            ReadError::Message("missing client_json in client form read".to_owned())
        })?;
        let item = read_stored_item(
            conn,
            session,
            epoch,
            &client_json,
            output_blob.as_deref(),
            owner_json.as_deref(),
        )?;
        let final_item = if wire_version == Some(AGENT_SESSION_ITEM_WIRE_VERSION) {
            item
        } else {
            let turn_state = states.as_ref().and_then(|s| display_turn_state(&item, s));
            let resolved = resolve_journal_domain_display(item, wire_version, None, turn_state);
            agent_journal_item_for_wire(&resolved).0
        };
        forms.insert(item_id, final_item);
    }

    Ok(ids.iter().filter_map(|id| forms.get(id).cloned()).collect())
}

pub fn read_projected_stop_notes(
    conn: &Connection,
    session: &str,
    epoch: &str,
    operation: &Value,
) -> Result<Value, ReadError> {
    let after_ordinal = req_i64(operation, "afterOrdinal")?;
    let limit = req_i64(operation, "limit")?.clamp(1, 128) as usize;
    let mut stmt = conn.prepare_cached(
        "SELECT ordinal, item_id FROM journal_items item INDEXED BY journal_items_original_stop_note
         WHERE session_id=? AND epoch=? AND hidden=0 AND original_stop_note_json IS NOT NULL
           AND ordinal>?
         ORDER BY ordinal LIMIT ?",
    )?;
    let rows: Vec<(i64, String)> = stmt
        .query_map(
            params![session, epoch, after_ordinal, limit as i64],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?
        .collect::<rusqlite::Result<_>>()?;
    let next_ordinal = if rows.len() == limit {
        rows.last().map(|(ord, _)| *ord)
    } else {
        None
    };
    let ids: Vec<String> = rows.into_iter().map(|(_, id)| id).collect();
    let items: Vec<Value> = read_client_items(conn, session, epoch, &ids)?
        .into_iter()
        .filter(|it| it["body"]["kind"] == "status" && it["body"].get("failure").is_none())
        .collect();
    Ok(json!({ "kind": "projected-stop-notes", "items": items, "nextOrdinal": next_ordinal }))
}

fn acp_history_has_output(body: &Value) -> bool {
    let kind = body["kind"].as_str();
    if kind == Some("turn") || (kind == Some("message") && body["role"].as_str() == Some("user")) {
        return false;
    }
    if kind != Some("message") {
        return true;
    }
    body["blocks"].as_array().is_some_and(|blocks| {
        blocks.iter().any(|b| {
            b["type"].as_str() != Some("text") || !b["text"].as_str().unwrap_or("").is_empty()
        })
    })
}

fn acp_prompt_digest(blocks: &[Value]) -> Option<String> {
    if !blocks.iter().all(|b| b["type"].as_str() == Some("text")) {
        return None;
    }
    let joined: String = blocks
        .iter()
        .filter_map(|b| b["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let mut bytes = Vec::with_capacity(joined.len() * 2);
    for unit in joined.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    Some(sha256_hex(&bytes))
}

pub fn read_acp_history(
    conn: &Connection,
    session: &str,
    epoch: &str,
    operation: &Value,
) -> Result<Value, ReadError> {
    let agent = req_str(operation, "agent")?;
    let target_session = req_str(operation, "sessionId")?;
    let provider_session_id = req_str(operation, "providerSessionId")?;
    let after = operation["after"].as_array().and_then(|arr| {
        if arr.len() == 4 {
            Some((
                arr[0].as_str()?.to_owned(),
                arr[1].as_i64()?,
                arr[2].as_i64()?,
                arr[3].as_i64()?,
            ))
        } else {
            None
        }
    });

    let encoded = provider_key_part(provider_session_id);
    let ns_start = format!("p:{encoded}:");
    let ns_end = format!("p:{encoded};");
    let mut turn_rows = Vec::new();
    let mut left = ACP_TURNS_PAGE;
    let select = "SELECT item_id,sequence,sequence_index,turn_id,opener_item_id,ordinal FROM journal_items
                  INDEXED BY journal_items_named_turn WHERE session_id=? AND epoch=? AND hidden=0 AND turn_id IS NOT NULL";
    if let Some((ref tid, seq, seq_idx, ord)) = after {
        let mut stmt = conn.prepare_cached(&format!(
            "{select} AND turn_id=? AND (sequence,sequence_index,ordinal)>(?,?,?)
             ORDER BY sequence,sequence_index,ordinal LIMIT ?"
        ))?;
        let mut rows = stmt.query(params![session, epoch, tid, seq, seq_idx, ord, left as i64])?;
        while let Some(row) = rows.next()? {
            left -= 1;
            turn_rows.push((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, i64>(5)?,
            ));
        }
    }
    if left > 0 {
        let cmp = if after.is_some() { ">" } else { ">=" };
        let lower = after
            .as_ref()
            .map_or(ns_start.as_str(), |(t, _, _, _)| t.as_str());
        let mut stmt = conn.prepare_cached(&format!(
            "{select} AND turn_id{cmp}? AND turn_id<?
             ORDER BY turn_id,sequence,sequence_index,ordinal LIMIT ?"
        ))?;
        let mut rows = stmt.query(params![session, epoch, lower, &ns_end, left as i64])?;
        while let Some(row) = rows.next()? {
            turn_rows.push((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, i64>(5)?,
            ));
        }
    }

    let mut turns = Vec::new();
    let mut natives = Vec::new();
    let mut scanned = 0usize;
    let mut last: Option<Value> = None;
    let mut scoped_stmt = conn.prepare_cached(&format!(
        "SELECT item_id,kind FROM journal_items INDEXED BY journal_items_stop_turn
         WHERE session_id=? AND epoch=? AND hidden=0 AND turn_item_id=? AND kind IN {ACP_KINDS}"
    ))?;

    for (item_id, seq, seq_idx, turn_id, opener_item_id, ord) in turn_rows {
        scanned += 1;
        last = Some(json!([turn_id, seq, seq_idx, ord]));
        let Some(ParsedItemKey::Legacy {
            agent: id_agent,
            session_id: id_sess,
            record_id,
        }) = parse_item_key(&item_id)
        else {
            continue;
        };
        if id_agent != agent || id_sess != target_session {
            continue;
        }
        turns.push(json!({ "itemId": item_id, "userItemId": opener_item_id }));
        let Some(ref user_item_id) = opener_item_id else {
            continue;
        };
        if !matches!(
            parse_item_key(user_item_id),
            Some(ParsedItemKey::Orca { .. })
        ) || record_id != format!("turn-lifecycle:{turn_id}")
        {
            continue;
        }
        let user = visible_item(conn, session, epoch, user_item_id)?;
        let mut output = false;
        let mut scoped_rows = scoped_stmt.query(params![session, epoch, &item_id])?;
        while let Some(srow) = scoped_rows.next()? {
            let sid = srow.get::<_, String>(0)?;
            let skind = srow.get::<_, String>(1)?;
            output = if skind == "message" {
                let it = visible_item(conn, session, epoch, &sid)?;
                it.is_some_and(|v| acp_history_has_output(&v["body"]))
            } else {
                skind != "turn"
            };
            if output {
                break;
            }
        }
        let text = user.as_ref().and_then(|u| {
            let b = &u["body"];
            if b["kind"].as_str() == Some("message") && b.get("command").is_none() {
                b["blocks"]
                    .as_array()
                    .and_then(|arr| acp_prompt_digest(arr))
            } else {
                None
            }
        });
        natives.push(json!({
            "itemId": item_id,
            "sequence": seq,
            "ordinal": ord,
            "output": output,
            "text": text,
        }));
    }

    let adopted_prefix = legacy_item_key(agent, provider_session_id, "");
    let mut adopted_end = adopted_prefix.clone();
    if let Some(ch) = adopted_end.pop() {
        if let Some(next_ch) = char::from_u32(ch as u32 + 1) {
            adopted_end.push(next_ch);
        }
    }
    let mut adopted = false;
    let mut adopted_stmt = conn.prepare_cached(&format!(
        "SELECT item_id FROM journal_items
         WHERE session_id=? AND epoch=? AND item_id>=? AND item_id<? AND hidden=0 AND kind IN {ACP_KINDS}"
    ))?;
    let mut arows = adopted_stmt.query(params![session, epoch, &adopted_prefix, &adopted_end])?;
    while let Some(arow) = arows.next()? {
        let aid = arow.get::<_, String>(0)?;
        if let Some(ParsedItemKey::Legacy {
            agent: id_agent,
            session_id: id_sess,
            ..
        }) = parse_item_key(&aid)
        {
            if id_agent == agent && id_sess == provider_session_id {
                adopted = true;
                break;
            }
        }
    }

    let latest_turn_item_id: Option<String> = if after.is_some() {
        None
    } else {
        conn.query_row(
            "SELECT item_id FROM journal_items INDEXED BY journal_items_turn_marker
             WHERE session_id=? AND epoch=? AND hidden=0 AND turn_marker=1
             ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1",
            params![session, epoch],
            |row| row.get(0),
        )
        .optional()?
    };

    Ok(json!({
        "kind": "acp-history",
        "history": {
            "turns": turns,
            "natives": natives,
            "latestTurnItemId": latest_turn_item_id,
            "adopted": adopted,
            "next": if scanned == ACP_TURNS_PAGE { last } else { None },
        }
    }))
}

pub fn read_acp_history_rows(
    conn: &Connection,
    session: &str,
    epoch: &str,
    operation: &Value,
) -> Result<Value, ReadError> {
    let item_ids = operation["itemIds"]
        .as_array()
        .ok_or_else(|| ReadError::Message("itemIds must be an array".to_owned()))?;
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT sequence, turn_item_id FROM journal_items
         WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0 AND kind IN {ACP_KINDS}"
    ))?;
    let mut rows = Vec::new();
    for id_val in item_ids {
        let Some(item_id) = id_val.as_str() else {
            continue;
        };
        if let Some((seq, tid)) = stmt
            .query_row(params![session, epoch, item_id], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, Option<String>>(1)?))
            })
            .optional()?
        {
            rows.push(json!({
                "itemId": item_id,
                "sequence": seq,
                "turnItemId": tid,
            }));
        }
    }
    Ok(json!({ "kind": "acp-history-rows", "rows": rows }))
}

pub fn read_acp_history_items(
    conn: &Connection,
    session: &str,
    epoch: &str,
    operation: &Value,
) -> Result<Value, ReadError> {
    let item_ids = operation["itemIds"]
        .as_array()
        .ok_or_else(|| ReadError::Message("itemIds must be an array".to_owned()))?;
    let sql = format!(
        "SELECT {}, output_blob, item_owner_json FROM journal_items
         WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0",
        bounded_stored_json_sql("payload_json", "payload_json", None, Some("payload_json"))
    );
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut items = Vec::new();
    let mut canonical = Vec::new();
    let mut used = 0usize;

    for id_val in item_ids {
        let Some(item_id) = id_val.as_str() else {
            continue;
        };
        let row = stmt
            .query_row(params![session, epoch, item_id], |row| {
                Ok((
                    bounded_stored_json_from_row(row, "payload_json"),
                    row.get::<_, Option<Vec<u8>>>("output_blob")?,
                    row.get::<_, Option<String>>("item_owner_json")?,
                ))
            })
            .optional()?;
        if let Some((json_res, blob, owner)) = row {
            let json_str = json_res?;
            let (bytes, parsed_opt) = match &blob {
                None => {
                    let owner_extra = owner
                        .as_deref()
                        .filter(|s| !s.is_empty())
                        .map_or(0, |s| s.len() + 13);
                    (json_str.encode_utf16().count() + owner_extra, None)
                }
                Some(_) => {
                    let parsed = parse_json_str(&json_str)?;
                    let b = json_str.encode_utf16().count()
                        + stored_text_json_bytes(&parsed)
                        + hydrated_item_owner_wire_bytes(&parsed, owner.as_deref());
                    (b, Some(parsed))
                }
            };
            if !items.is_empty() && used + bytes > ITEMS_BY_KIND_PAGE_JSON_BUDGET {
                break;
            }
            used += bytes;
            let val = match parsed_opt {
                Some(p) => p,
                None => parse_json_str(&json_str)?,
            };
            items.push(hydrate_stored_item_value(
                conn,
                session,
                epoch,
                val,
                blob.as_deref(),
                owner.as_deref(),
            )?);
        }
        canonical.push(json!([
            item_id,
            canonical_item_id(conn, session, epoch, item_id)?
        ]));
    }
    let consumed = canonical.len();
    Ok(json!({
        "kind": "acp-history-items",
        "items": items,
        "canonical": canonical,
        "consumed": consumed,
    }))
}

pub fn read_rewind_target(
    conn: &Connection,
    session: &str,
    epoch: &str,
    item_id: &str,
) -> Result<Value, ReadError> {
    let (last_seq, boundary_val): (i64, i64) = conn.query_row(
        "SELECT last_sequence,context_boundary FROM journal_chat_state WHERE session_id=? AND epoch=?",
        params![session, epoch],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let ep = context_epoch(epoch, boundary_val);
    let cleared: Option<i64> = conn
        .query_row(
            "SELECT sequence FROM journal_items INDEXED BY journal_items_context_clear
             WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1
             ORDER BY sequence DESC LIMIT 1",
            params![session, epoch],
            |row| row.get(0),
        )
        .optional()?;
    let floor = cleared.map(|seq| json!({ "epoch": &ep, "sequence": seq }));
    let floor_seq = cleared;

    let selected = visible_item(conn, session, epoch, item_id)?;
    let record_raw: Option<String> = conn
        .query_row(
            "SELECT record_json FROM agent_session_records WHERE session_id=?",
            [session],
            |row| row.get(0),
        )
        .optional()?;
    let boundary_anchor: Option<String> = record_raw
        .as_deref()
        .and_then(|r| serde_json::from_str::<Value>(r).ok())
        .filter(|v| {
            v["schemaVersion"].as_i64() == Some(2) && v["sessionId"].as_str() == Some(session)
        })
        .and_then(|v| {
            let cb = &v["forkedFrom"]["childBoundary"];
            if cb["kind"].as_str() == Some("item") {
                cb["itemId"].as_str().map(str::to_owned)
            } else {
                None
            }
        });
    let inherited = match boundary_anchor {
        Some(ref anchor_id) => conn
            .query_row(
                "SELECT 1 FROM journal_items selected CROSS JOIN journal_items anchor
                 WHERE selected.session_id=? AND selected.epoch=? AND selected.item_id=? AND selected.hidden=0
                   AND anchor.session_id=selected.session_id AND anchor.epoch=selected.epoch
                   AND anchor.item_id=? AND anchor.hidden=0
                   AND (selected.sequence,selected.sequence_index,selected.ordinal)<=(anchor.sequence,anchor.sequence_index,anchor.ordinal)",
                params![session, epoch, item_id, anchor_id],
                |_| Ok(true),
            )
            .optional()?
            .unwrap_or(false),
        None => false,
    };

    let selected_seq = selected.as_ref().and_then(|it| it["sequence"].as_i64());
    let mut eligible = false;
    if let Some(ref sel) = selected {
        let above_floor = floor_seq.is_none_or(|f| selected_seq.unwrap_or(0) > f);
        let is_user = sel["body"]["kind"].as_str() == Some("message")
            && sel["body"]["role"].as_str() == Some("user")
            && sel["body"]["origin"].as_str() != Some("automation-run");
        let scope_kind = sel["turnScope"]["kind"].as_str();
        if !inherited && above_floor && is_user && scope_kind != Some("unknown") {
            if scope_kind != Some("turn") {
                eligible = true;
            } else if let Some(turn_item_id) = sel["turnScope"]["turnItemId"].as_str() {
                if let Some(turn_item) = visible_item(conn, session, epoch, turn_item_id)? {
                    if let Some(opener) =
                        read_turn(&turn_item["body"]).and_then(|t| t["userItemId"].as_str())
                    {
                        let canon = canonical_item_id(conn, session, epoch, opener)?;
                        eligible = canon == sel["itemId"].as_str().unwrap_or("");
                    }
                }
            }
        }
    }

    Ok(json!({
        "kind": "rewind-target",
        "target": {
            "cursor": { "epoch": ep, "sequence": last_seq },
            "floor": floor,
            "sequence": selected_seq,
            "eligible": eligible,
        }
    }))
}

pub fn read_rewind_cut(
    conn: &Connection,
    session: &str,
    epoch: &str,
    target: &Value,
) -> Result<Value, ReadError> {
    let target_item_id = req_str(target, "itemId")?;
    let target_provider = req_str(target, "provider")?;
    let target_native_id = req_str(target, "nativeId")?;
    let portable = target["portable"].as_bool() == Some(true);

    let floor: i64 = conn
        .query_row(
            "SELECT MAX(sequence) FROM journal_items INDEXED BY journal_items_context_clear
             WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1",
            params![session, epoch],
            |row| row.get::<_, Option<i64>>(0),
        )?
        .unwrap_or(0);

    let joins = "LEFT JOIN journal_items owner
        ON owner.session_id=item.session_id AND owner.epoch=item.epoch AND owner.item_id=item.turn_item_id
        LEFT JOIN journal_submission_attempts send
        ON send.session_id=item.session_id AND send.epoch=item.epoch AND send.item_id=item.item_id AND send.current=1";
    let selected = conn
        .query_row(
            &format!(
                "SELECT item.sequence,item.sequence_index,item.ordinal,
                   CASE WHEN send.dispatch_state='accepted' THEN COALESCE(send.provider_item_id,item.item_id)
                     ELSE item.item_id END AS provider_item_id
                 FROM journal_items item {joins}
                 WHERE item.session_id=? AND item.epoch=? AND item.item_id=? AND item.hidden=0 AND item.sequence>?"
            ),
            params![session, epoch, target_item_id, floor],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                ))
            },
        )
        .optional()?;
    let Some((sel_seq, sel_idx, sel_ord, provider_item_id)) = selected else {
        return Ok(json!({ "kind": "rewind-cut", "cut": Value::Null }));
    };

    let parsed = parse_item_key(&provider_item_id);
    let claude =
        matches!(parsed, Some(ParsedItemKey::Claude { .. })) && target_provider == "claude";
    if !portable && !claude {
        let valid_codex = matches!(
            &parsed,
            Some(ParsedItemKey::Codex { thread_id, .. })
                if target_provider == "codex" && thread_id == target_native_id
        );
        if !valid_codex {
            return Ok(json!({ "kind": "rewind-cut", "cut": Value::Null }));
        }
    }
    if portable {
        return Ok(json!({
            "kind": "rewind-cut",
            "cut": { "floor": floor, "providerItemId": provider_item_id, "freshSession": true }
        }));
    }
    if let (
        true,
        Some(ParsedItemKey::Claude {
            session_id: key_sess,
            uuid,
        }),
    ) = (claude, &parsed)
    {
        return Ok(json!({
            "kind": "rewind-cut",
            "cut": {
                "floor": floor,
                "providerItemId": provider_item_id,
                "beforeMessage": { "sessionId": key_sess, "uuid": uuid }
            }
        }));
    }
    let Some(ParsedItemKey::Codex {
        thread_id, turn_id, ..
    }) = parsed
    else {
        return Ok(json!({ "kind": "rewind-cut", "cut": Value::Null }));
    };

    let adopted = "send.dispatch_state='accepted' AND send.provider_item_id IS NOT NULL";
    let thread_sql =
        format!("CASE WHEN {adopted} THEN send.codex_thread_id ELSE item.codex_thread_id END");
    let native_turn_sql =
        format!("CASE WHEN {adopted} THEN send.codex_turn_id ELSE item.codex_turn_id END");
    let member_sql = format!(
        "CASE WHEN ({thread_sql})=context.native_id THEN ({native_turn_sql})
         WHEN item.turn_scope_kind='turn' THEN owner.provider_turn_id ELSE item.provider_turn_id END"
    );
    let context_cte = "WITH rewind_context(session_id,epoch,floor,sequence,sequence_index,ordinal,native_id) AS (VALUES(?,?,?,?,?,?,?))";

    let boundary = conn
        .query_row(
            &format!(
                "{context_cte}, candidates AS (
                   SELECT item_id FROM journal_items INDEXED BY journal_items_codex_turn
                     WHERE session_id=? AND epoch=? AND hidden=0 AND codex_thread_id=? AND codex_turn_id=?
                   UNION SELECT item_id FROM journal_submission_attempts INDEXED BY journal_submission_codex_turn
                     WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state='accepted' AND codex_thread_id=? AND codex_turn_id=?
                   UNION SELECT item_id FROM journal_items INDEXED BY journal_items_provider_turn
                     WHERE session_id=? AND epoch=? AND hidden=0 AND provider_turn_id=?
                   UNION SELECT item.item_id FROM journal_items owner INDEXED BY journal_items_provider_turn
                     CROSS JOIN journal_items item INDEXED BY journal_items_stop_turn
                     WHERE owner.session_id=? AND owner.epoch=? AND owner.provider_turn_id=?
                       AND item.session_id=owner.session_id AND item.epoch=owner.epoch AND item.hidden=0
                       AND item.turn_item_id=owner.item_id AND item.turn_item_id IS NOT NULL)
                 SELECT item.sequence,item.sequence_index,item.ordinal FROM rewind_context context
                 CROSS JOIN candidates CROSS JOIN journal_items item {joins}
                 WHERE item.session_id=context.session_id AND item.epoch=context.epoch AND item.item_id=candidates.item_id
                   AND item.hidden=0 AND item.sequence>context.floor AND ({member_sql})=?
                 ORDER BY item.sequence,item.sequence_index,item.ordinal LIMIT 1"
            ),
            params![
                session,
                epoch,
                floor,
                sel_seq,
                sel_idx,
                sel_ord,
                target_native_id,
                session,
                epoch,
                &thread_id,
                &turn_id,
                session,
                epoch,
                &thread_id,
                &turn_id,
                session,
                epoch,
                &turn_id,
                session,
                epoch,
                &turn_id,
                &turn_id,
            ],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?)),
        )
        .optional()?;
    let Some((b_seq, b_idx, b_ord)) = boundary else {
        return Ok(json!({ "kind": "rewind-cut", "cut": Value::Null }));
    };

    let last_kept: Option<String> = conn
        .query_row(
            &format!(
                "{context_cte}, rewind_kept_turns AS MATERIALIZED (
                   SELECT DISTINCT {member_sql} AS member FROM rewind_context context
                   CROSS JOIN journal_items item INDEXED BY journal_items_visible_position
                   {joins}
                   WHERE item.session_id=context.session_id AND item.epoch=context.epoch AND item.hidden=0
                     AND item.sequence>context.floor AND (item.sequence,item.sequence_index,item.ordinal)<(context.sequence,context.sequence_index,context.ordinal)
                     AND ({member_sql}) IS NOT NULL),
                 candidates AS (
                   SELECT item_id FROM journal_items INDEXED BY journal_items_codex_turn
                     WHERE session_id=? AND epoch=? AND hidden=0 AND codex_thread_id=? AND codex_turn_id IS NOT NULL
                   UNION SELECT item_id FROM journal_submission_attempts INDEXED BY journal_submission_codex_turn
                     WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state='accepted' AND codex_thread_id=?),
                 first_occurrences AS (
                   SELECT {native_turn_sql} AS turn_id,item.sequence,item.sequence_index,item.ordinal,
                     ROW_NUMBER() OVER (PARTITION BY {native_turn_sql}
                       ORDER BY item.sequence,item.sequence_index,item.ordinal) AS occurrence
                   FROM rewind_context context CROSS JOIN candidates CROSS JOIN journal_items item {joins}
                   WHERE item.session_id=context.session_id AND item.epoch=context.epoch AND item.item_id=candidates.item_id
                     AND item.hidden=0 AND ({thread_sql})=context.native_id
                     AND (item.sequence<=context.floor OR (item.hidden=0 AND item.sequence>context.floor
                       AND (send.dispatch_state IS NULL OR (send.dispatch_state<>'rejected' AND send.queued=0))
                       AND ((item.sequence,item.sequence_index,item.ordinal)<(context.sequence,context.sequence_index,context.ordinal)
                         OR EXISTS(SELECT 1 FROM rewind_kept_turns WHERE member=({member_sql}))))))
                 SELECT turn_id FROM first_occurrences WHERE occurrence=1
                 ORDER BY sequence DESC,sequence_index DESC,ordinal DESC LIMIT 1"
            ),
            params![
                session,
                epoch,
                floor,
                b_seq,
                b_idx,
                b_ord,
                target_native_id,
                session,
                epoch,
                &thread_id,
                session,
                epoch,
                &thread_id,
            ],
            row_string_0,
        )
        .optional()?
        .flatten();

    Ok(json!({
        "kind": "rewind-cut",
        "cut": {
            "floor": floor,
            "providerItemId": provider_item_id,
            "beforeTurnId": turn_id,
            "keptTurnId": last_kept,
        }
    }))
}

pub fn _unused_row_ref(_r: &Row<'_>) {}

#[cfg(test)]
mod tests {
    use super::preview_page_bytes;
    use serde_json::json;

    #[test]
    fn preview_budget_counts_utf8_bytes_and_separator() {
        assert_eq!(preview_page_bytes(&json!({"text": "é"})), 14);
    }
}
