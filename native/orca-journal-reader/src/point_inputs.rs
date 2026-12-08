use crate::database_read::{req_i64, req_str};
use crate::ipc::ReadError;
use crate::journal_item::{hydrate_queue_card_owner, send_body_fingerprint, submission_key};
use crate::journal_rules::{dispatch_was_withdrawn, is_queued_submission, parse_json_str};
use crate::point_items::context_head;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

const PAGE: usize = 128;

pub fn read_input(
    conn: &Connection,
    session: &str,
    epoch: &str,
    operation: &Value,
) -> Result<Value, ReadError> {
    let kind = req_str(operation, "kind")?;
    if kind == "batch" {
        let reads = operation["reads"]
            .as_array()
            .ok_or_else(|| ReadError::Message("reads must be an array".to_owned()))?;
        let mut results = Vec::with_capacity(reads.len());
        for r in reads {
            results.push(read_input_single(conn, session, epoch, r)?);
        }
        return Ok(
            json!({ "kind": "input-read", "result": { "kind": "batch", "results": results } }),
        );
    }
    let res = read_input_single(conn, session, epoch, operation)?;
    Ok(json!({ "kind": "input-read", "result": res }))
}

fn read_input_single(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    let kind = req_str(op, "kind")?;
    match kind {
        "latest-submission" => {
            let fence = req_i64(op, "fence")?;
            let raw: Option<String> = conn
                .query_row(
                    "SELECT payload_json FROM journal_submission_attempts
                     WHERE session_id=? AND epoch=? AND current=1 AND dispatch_fence=?
                     ORDER BY submitted_at DESC, ordinal DESC LIMIT 1",
                    params![session, epoch, fence],
                    |row| row.get(0),
                )
                .optional()?;
            let mut obj = Map::new();
            obj.insert("kind".to_owned(), json!(kind));
            if let Some(r) = raw {
                obj.insert("submission".to_owned(), parse_json_str(&r)?);
            }
            Ok(Value::Object(obj))
        }
        "first-queued" => {
            let list = query_unsettled_submissions(conn, session, epoch, true)?;
            let first = list.into_iter().find(is_queued_submission);
            let mut obj = Map::new();
            obj.insert("kind".to_owned(), json!(kind));
            if let Some(s) = first {
                obj.insert("submission".to_owned(), s);
            }
            Ok(Value::Object(obj))
        }
        "entered-submissions" => {
            let list: Vec<Value> = query_unsettled_submissions(conn, session, epoch, false)?
                .into_iter()
                .filter(|s| !is_queued_submission(s))
                .collect();
            Ok(json!({ "kind": kind, "submissions": list }))
        }
        "sending-submissions" | "pending-submissions" => {
            let list = query_unsettled_submissions(conn, session, epoch, true)?;
            Ok(json!({ "kind": kind, "submissions": list }))
        }
        "unsettled-submissions" => {
            let list = query_unsettled_submissions(conn, session, epoch, false)?;
            Ok(json!({ "kind": kind, "submissions": list }))
        }
        "recoverable-submissions" => {
            let list = query_recoverable_submissions(conn, session, epoch)?;
            Ok(json!({ "kind": kind, "submissions": list }))
        }
        "recovered-unknown-ids" => {
            let ids: Vec<String> = query_unsettled_submissions(conn, session, epoch, false)?
                .into_iter()
                .filter(|s| {
                    s["dispatchState"].as_str() == Some("unknown")
                        && s["recovered"].as_bool() == Some(true)
                })
                .filter_map(|s| s["clientMessageId"].as_str().map(str::to_owned))
                .collect();
            Ok(json!({ "kind": kind, "ids": ids }))
        }
        "accepted-submissions" => {
            let subs = query_accepted_inputs_after(conn, session, epoch, None)?;
            let seq: i64 = conn
                .query_row(
                    "SELECT receipt.cursor_sequence FROM journal_send_receipts receipt
                     WHERE receipt.session_id=? AND receipt.epoch=? AND EXISTS(
                       SELECT 1 FROM journal_submission_attempts attempt
                       WHERE attempt.session_id=receipt.session_id AND attempt.epoch=receipt.epoch
                         AND attempt.message_id=receipt.message_id AND attempt.current=1)
                     ORDER BY receipt.cursor_sequence DESC, receipt.message_id DESC LIMIT 1",
                    params![session, epoch],
                    |row| row.get(0),
                )
                .optional()?
                .unwrap_or(0);
            Ok(json!({ "kind": kind, "submissions": subs, "latestReceiptSequence": seq }))
        }
        "accepted-inputs-after" => {
            let after_seq = op["sequence"].as_i64();
            let subs = query_accepted_inputs_after(conn, session, epoch, after_seq)?;
            Ok(json!({ "kind": kind, "submissions": subs }))
        }
        "linked-to" => {
            let msg_id = req_str(op, "messageId")?;
            let subs = query_linked_inputs(conn, session, epoch, msg_id)?;
            Ok(json!({ "kind": kind, "submissions": subs }))
        }
        "input-for-item" => {
            let item_id = req_str(op, "itemId")?;
            let raw: Option<String> = conn
                .query_row(
                    "SELECT payload_json FROM journal_submission_attempts
                     WHERE session_id=? AND epoch=? AND item_id=? AND current=1",
                    params![session, epoch, item_id],
                    |row| row.get(0),
                )
                .optional()?;
            let mut obj = Map::new();
            obj.insert("kind".to_owned(), json!(kind));
            if let Some(r) = raw {
                obj.insert("submission".to_owned(), parse_json_str(&r)?);
            }
            Ok(Value::Object(obj))
        }
        "input-ordinal" => {
            let cid = req_str(op, "clientMessageId")?;
            let ord: Option<i64> = conn
                .query_row(
                    "SELECT ordinal FROM journal_submission_attempts
                     WHERE session_id=? AND epoch=? AND message_id=? AND current=1",
                    params![session, epoch, cid],
                    |row| row.get(0),
                )
                .optional()?;
            Ok(json!({ "kind": kind, "ordinal": ord }))
        }
        "input-count" => {
            let count: i64 = conn.query_row(
                "SELECT COALESCE(MAX(ordinal),-1)+1 FROM journal_submission_attempts
                 WHERE session_id=? AND epoch=?",
                params![session, epoch],
                |row| row.get(0),
            )?;
            Ok(json!({ "kind": kind, "count": count }))
        }
        "capture-keys" => {
            let present = op["present"]
                .as_array()
                .ok_or_else(|| ReadError::Message("present must be an array".to_owned()))?;
            let mut keys: HashSet<String> = present
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect();
            let mut after = String::new();
            let mut stmt = conn.prepare_cached(
                "SELECT message_id FROM journal_submission_attempts
                 WHERE session_id=? AND epoch=? AND current=1 AND message_id>?
                 ORDER BY message_id LIMIT ?",
            )?;
            loop {
                let rows: Vec<String> = stmt
                    .query_map(params![session, epoch, after, PAGE as i64], |r| r.get(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                let last = rows.last().cloned();
                let count = rows.len();
                for mid in rows {
                    keys.insert(submission_key(&mid));
                }
                if count < PAGE || last.is_none() {
                    break;
                }
                after = last.unwrap();
            }
            let mut sorted: Vec<String> = keys.into_iter().collect();
            sorted.sort();
            Ok(json!({ "kind": kind, "keys": sorted }))
        }
        "newest-turn" => {
            let max_seq: Option<i64> = conn
                .query_row(
                    "SELECT sequence FROM journal_items
                     WHERE session_id=? AND epoch=? AND turn_marker=1
                     ORDER BY sequence DESC LIMIT 1",
                    params![session, epoch],
                    |row| row.get(0),
                )
                .optional()?;
            let turn = match max_seq {
                None => None,
                Some(seq) => {
                    let mut newest: Option<(String, i64)> = None;
                    let mut after = -1i64;
                    let mut stmt = conn.prepare_cached(
                        "SELECT item_id, sequence_index, ordinal FROM journal_items
                         WHERE session_id=? AND epoch=? AND turn_marker=1 AND sequence=? AND ordinal>?
                         ORDER BY ordinal LIMIT ?",
                    )?;
                    loop {
                        let mut rows =
                            stmt.query(params![session, epoch, seq, after, PAGE as i64])?;
                        let mut count = 0usize;
                        while let Some(row) = rows.next()? {
                            let id = row.get::<_, String>(0)?;
                            let idx = row.get::<_, i64>(1)?;
                            after = row.get::<_, i64>(2)?;
                            count += 1;
                            if newest.as_ref().is_none_or(|(nid, nidx)| {
                                idx > *nidx || (idx == *nidx && id > *nid)
                            }) {
                                newest = Some((id, idx));
                            }
                        }
                        if count < PAGE {
                            break;
                        }
                    }
                    match newest {
                        Some((id, _)) => {
                            let raw: String = conn.query_row(
                                "SELECT payload_json FROM journal_items
                                 WHERE session_id=? AND epoch=? AND item_id=?",
                                params![session, epoch, id],
                                |r| r.get(0),
                            )?;
                            let mut turn =
                                crate::journal_rules::read_turn(&parse_json_str(&raw)?["body"])
                                    .cloned();
                            if let Some(Value::Object(ref mut obj)) = turn {
                                obj.remove("kind");
                            }
                            turn
                        }
                        None => None,
                    }
                }
            };
            Ok(json!({ "kind": kind, "turn": turn }))
        }
        "earlier-operations" => {
            let earliest = read_earliest_accepted_operation_sequence(conn, session, epoch, op)?;
            Ok(json!({ "kind": kind, "earliestSequence": earliest }))
        }
        "submission-at" => {
            let seq = req_i64(op, "sequence")?;
            let raw: Option<String> = conn
                .query_row(
                    "SELECT payload_json FROM journal_submission_attempts
                     WHERE session_id=? AND epoch=? AND current=1 AND submitted_sequence=?
                     ORDER BY ordinal DESC LIMIT 1",
                    params![session, epoch, seq],
                    |row| row.get(0),
                )
                .optional()?;
            let mut obj = Map::new();
            obj.insert("kind".to_owned(), json!(kind));
            if let Some(r) = raw {
                obj.insert("submission".to_owned(), parse_json_str(&r)?);
            }
            Ok(Value::Object(obj))
        }
        "signed-out-at" => {
            let fence = req_i64(op, "fence")?;
            let answer: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM journal_submission_attempts
                 WHERE session_id=? AND epoch=? AND current=1 AND signed_out=1 AND dispatch_fence=? LIMIT 1)",
                params![session, epoch, fence],
                |row| row.get(0),
            )?;
            Ok(json!({ "kind": kind, "answer": answer }))
        }
        "sent-after" | "accepted-after" => {
            let seq = req_i64(op, "sequence")?;
            let extra = if kind == "sent-after" {
                "AND dispatch_state<>'rejected'"
            } else {
                ""
            };
            let sql = format!(
                "SELECT EXISTS(SELECT 1 FROM journal_submission_attempts
                 WHERE session_id=? AND epoch=? AND current=1 AND accepted_sequence IS NOT NULL
                   {extra} AND accepted_sequence>? LIMIT 1)"
            );
            let answer: bool =
                conn.query_row(&sql, params![session, epoch, seq], |row| row.get(0))?;
            Ok(json!({ "kind": kind, "answer": answer }))
        }
        "stopped-history-inputs" => {
            let excluding = req_str(op, "excluding")?;
            let after_seq = op["afterSequence"].as_i64().unwrap_or(0);
            let subs = query_stopped_history_inputs(conn, session, epoch, excluding, after_seq)?;
            Ok(json!({ "kind": kind, "submissions": subs }))
        }
        "latest-accepted-handover" => {
            let seq: i64 = conn
                .query_row(
                    "SELECT accepted_handover_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?",
                    params![session, epoch],
                    |row| row.get(0),
                )
                .optional()?
                .ok_or_else(|| {
                    ReadError::Message("journal handover read targets a retired chat epoch".to_owned())
                })?;
            Ok(json!({ "kind": kind, "sequence": seq }))
        }
        _ => Err(ReadError::Unsupported),
    }
}

pub fn query_submission_by_id(
    conn: &Connection,
    session: &str,
    epoch: &str,
    message_id: &str,
) -> Result<Option<Value>, ReadError> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT payload_json FROM journal_submission_attempts
             WHERE session_id=? AND epoch=? AND message_id=? AND current=1",
            params![session, epoch, message_id],
            |row| row.get(0),
        )
        .optional()?;
    match raw {
        Some(r) => Ok(Some(parse_json_str(&r)?)),
        None => Ok(None),
    }
}

pub fn query_unsettled_submissions(
    conn: &Connection,
    session: &str,
    epoch: &str,
    pending_only: bool,
) -> Result<Vec<Value>, ReadError> {
    let filter = if pending_only {
        "AND dispatch_state='pending'"
    } else {
        ""
    };
    let sql = format!(
        "SELECT message_id, ordinal, payload_json FROM journal_submission_attempts
         WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state IN ('pending','unknown')
           {filter} AND (ordinal, message_id)>(?, ?)
         ORDER BY ordinal, message_id LIMIT ?"
    );
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut after_ord = -1i64;
    let mut after_id = String::new();
    let mut out = Vec::new();
    loop {
        let mut rows = stmt.query(params![session, epoch, after_ord, after_id, PAGE as i64])?;
        let mut count = 0usize;
        while let Some(row) = rows.next()? {
            after_id = row.get::<_, String>(0)?;
            after_ord = row.get::<_, i64>(1)?;
            let raw = row.get::<_, String>(2)?;
            out.push(parse_json_str(&raw)?);
            count += 1;
        }
        if count < PAGE {
            break;
        }
    }
    Ok(out)
}

pub fn query_recoverable_submissions(
    conn: &Connection,
    session: &str,
    epoch: &str,
) -> Result<Vec<Value>, ReadError> {
    let mut stmt = conn.prepare_cached(
        "SELECT message_id, ordinal FROM journal_submission_attempts INDEXED BY journal_submission_recovery
         WHERE session_id=? AND epoch=? AND current=1
           AND (dispatch_state='pending' OR (dispatch_state='unknown' AND recovered=0))
           AND (ordinal, message_id)>(?, ?)
         ORDER BY ordinal, message_id LIMIT ?",
    )?;
    let mut ord = -1i64;
    let mut id = String::new();
    let mut out = Vec::new();
    loop {
        let mut batch = Vec::new();
        let mut rows = stmt.query(params![session, epoch, ord, id, PAGE as i64])?;
        while let Some(row) = rows.next()? {
            id = row.get(0)?;
            ord = row.get(1)?;
            batch.push(id.clone());
        }
        let count = batch.len();
        for mid in batch {
            if let Some(sub) = query_submission_by_id(conn, session, epoch, &mid)? {
                out.push(sub);
            }
        }
        if count < PAGE {
            break;
        }
    }
    Ok(out)
}

pub fn query_accepted_inputs_after(
    conn: &Connection,
    session: &str,
    epoch: &str,
    sequence: Option<i64>,
) -> Result<Vec<Value>, ReadError> {
    let mut out = Vec::new();
    let mut after: Option<(i64, i64)> = None;
    let seq_pred = if sequence.is_some() {
        "AND accepted_sequence>?"
    } else {
        ""
    };
    loop {
        let after_sql = if after.is_some() {
            "AND (accepted_sequence, ordinal)>(?, ?)"
        } else {
            ""
        };
        let sql = format!(
            "SELECT message_id, accepted_sequence, ordinal FROM journal_submission_attempts
             WHERE session_id=? AND epoch=? AND current=1 AND accepted_sequence IS NOT NULL
               {seq_pred} {after_sql}
             ORDER BY accepted_sequence, ordinal LIMIT ?"
        );
        let mut p: Vec<rusqlite::types::Value> =
            vec![session.to_owned().into(), epoch.to_owned().into()];
        if let Some(s) = sequence {
            p.push(s.into());
        }
        if let Some((a, b)) = after {
            p.push(a.into());
            p.push(b.into());
        }
        p.push((PAGE as i64).into());
        let mut stmt = conn.prepare_cached(&sql)?;
        let mut rows = stmt.query(rusqlite::params_from_iter(p))?;
        let mut batch = Vec::new();
        while let Some(row) = rows.next()? {
            batch.push((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
            ));
        }
        let count = batch.len();
        let last = batch.last().map(|r| (r.1, r.2));
        let mut group: Vec<(String, i64)> = Vec::new();
        for (mid, seq, _) in batch {
            if let Some((_, prev_seq)) = group.first() {
                if *prev_seq != seq {
                    group.sort_by(|a, b| a.0.cmp(&b.0));
                    for (gid, _) in group.drain(..) {
                        if let Some(sub) = query_submission_by_id(conn, session, epoch, &gid)? {
                            out.push(sub);
                        }
                    }
                }
            }
            group.push((mid, seq));
        }
        group.sort_by(|a, b| a.0.cmp(&b.0));
        for (gid, _) in group {
            if let Some(sub) = query_submission_by_id(conn, session, epoch, &gid)? {
                out.push(sub);
            }
        }
        if count < PAGE || last.is_none() {
            break;
        }
        after = last;
    }
    Ok(out)
}

pub fn query_linked_inputs(
    conn: &Connection,
    session: &str,
    epoch: &str,
    message_id: &str,
) -> Result<Vec<Value>, ReadError> {
    let mut cands: Vec<(i64, Value)> = Vec::new();
    let mut after: Option<(i64, i64, i64)> = None;
    loop {
        let after_sql = if after.is_some() {
            "AND (attempt_sequence,attempt_index,ordinal)>(?,?,?)"
        } else {
            ""
        };
        let sql = format!(
            "SELECT message_id,attempt_sequence,attempt_index,ordinal
             FROM journal_submission_attempts
             WHERE session_id=? AND epoch=? AND current=1 AND admission_family_id=? {after_sql}
             ORDER BY attempt_sequence,attempt_index,ordinal LIMIT ?"
        );
        let mut p: Vec<rusqlite::types::Value> = vec![
            session.to_owned().into(),
            epoch.to_owned().into(),
            message_id.to_owned().into(),
        ];
        if let Some((a, b, c)) = after {
            p.push(a.into());
            p.push(b.into());
            p.push(c.into());
        }
        p.push((PAGE as i64).into());
        let mut stmt = conn.prepare_cached(&sql)?;
        let mut rows = stmt.query(rusqlite::params_from_iter(p))?;
        let mut batch = Vec::new();
        while let Some(row) = rows.next()? {
            batch.push((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
            ));
        }
        let count = batch.len();
        let last = batch.last().map(|r| (r.1, r.2, r.3));
        for (mid, _, _, ord) in batch {
            if let Some(sub) = query_submission_by_id(conn, session, epoch, &mid)? {
                cands.push((ord, sub));
            }
        }
        if count < PAGE || last.is_none() {
            break;
        }
        after = last;
    }
    cands.sort_by_key(|(ord, _)| *ord);
    Ok(cands.into_iter().map(|(_, sub)| sub).collect())
}

fn query_stopped_history_inputs(
    conn: &Connection,
    session: &str,
    epoch: &str,
    excluding: &str,
    after_sequence: i64,
) -> Result<Vec<Value>, ReadError> {
    let mut candidates = Vec::new();
    let mut after_ord = -1i64;
    let mut after_id = String::new();
    let mut stmt = conn.prepare_cached(
        "SELECT message_id, ordinal FROM journal_submission_attempts
         WHERE session_id=? AND epoch=? AND current=1 AND stopped_history=1 AND accepted_sequence>?
           AND (ordinal, message_id)>(?, ?) ORDER BY ordinal, message_id LIMIT ?",
    )?;
    loop {
        let mut rows = stmt.query(params![
            session,
            epoch,
            after_sequence,
            after_ord,
            after_id,
            PAGE as i64
        ])?;
        let mut count = 0usize;
        while let Some(row) = rows.next()? {
            after_id = row.get(0)?;
            after_ord = row.get(1)?;
            candidates.push(after_id.clone());
            count += 1;
        }
        if count < PAGE {
            break;
        }
    }
    if candidates.is_empty() {
        return Ok(Vec::new());
    }
    let mut covered = HashSet::new();
    after_ord = -1;
    after_id.clear();
    let mut cov_stmt = conn.prepare_cached(
        "SELECT message_id, ordinal FROM journal_submission_attempts
         WHERE session_id=? AND epoch=? AND current=1 AND covers_stopped_history=1
           AND message_id<>? AND (ordinal, message_id)>(?, ?) ORDER BY ordinal, message_id LIMIT ?",
    )?;
    let mut facts_stmt = conn.prepare_cached(
        "SELECT facts_json FROM journal_submission_attempts
         WHERE session_id=? AND epoch=? AND message_id=? AND current=1",
    )?;
    loop {
        let mut rows = cov_stmt.query(params![
            session,
            epoch,
            excluding,
            after_ord,
            after_id,
            PAGE as i64
        ])?;
        let mut mids = Vec::new();
        while let Some(row) = rows.next()? {
            after_id = row.get(0)?;
            after_ord = row.get(1)?;
            mids.push(after_id.clone());
        }
        let count = mids.len();
        for mid in mids {
            if let Some(raw) = facts_stmt
                .query_row(params![session, epoch, mid], |r| r.get::<_, String>(0))
                .optional()?
            {
                let parsed = parse_json_str(&raw)?;
                if let Some(arr) = parsed["carries"].as_array() {
                    for c in arr {
                        if let Some(cid) = c.as_str() {
                            covered.insert(cid.to_owned());
                        }
                    }
                }
            }
        }
        if count < PAGE {
            break;
        }
    }
    let mut out = Vec::new();
    for id in candidates {
        if !covered.contains(&id) {
            if let Some(sub) = query_submission_by_id(conn, session, epoch, &id)? {
                out.push(sub);
            }
        }
    }
    Ok(out)
}

fn read_earliest_accepted_operation_sequence(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op: &Value,
) -> Result<Option<i64>, ReadError> {
    let op_ids = op["operationIds"]
        .as_array()
        .ok_or_else(|| ReadError::Message("operationIds must be an array".to_owned()))?;
    let before_sequence = req_i64(op, "beforeSequence")?;
    let target_epoch = op["epoch"].as_str();
    if op_ids.is_empty() || before_sequence <= 1 {
        return Ok(None);
    }
    if let Some(ep) = target_epoch {
        if context_head(conn, session, epoch)?["epoch"].as_str() != Some(ep) {
            return Ok(None);
        }
    }
    let floor: i64 = conn
        .query_row(
            "SELECT MAX(sequence) FROM journal_items INDEXED BY journal_items_context_clear
             WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1",
            params![session, epoch],
            |row| row.get::<_, Option<i64>>(0),
        )?
        .unwrap_or(0);
    if before_sequence <= floor + 1 {
        return Ok(None);
    }
    let mut unique_ids = Vec::new();
    let mut seen = HashSet::new();
    for v in op_ids {
        if let Some(s) = v.as_str() {
            if seen.insert(s.to_owned()) {
                unique_ids.push(s.to_owned());
            }
        }
    }
    let mut direct_ids: HashSet<String> = unique_ids.iter().cloned().collect();
    if let Ok(mut qstmt) = conn.prepare_cached(
        "SELECT (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.consumedAs') END)
         FROM journal_queue_cards
         WHERE session_id=? AND epoch=? AND message_id IN (SELECT value FROM json_each(?))
           AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.consumedAs') END) IS NOT NULL",
    ) {
        let json_list = serde_json::to_string(&unique_ids).unwrap_or_else(|_| "[]".to_owned());
        if let Ok(mut rows) = qstmt.query(params![session, epoch, json_list]) {
            while let Some(r) = rows.next()? {
                if let Some(ca) = r.get::<_, Option<String>>(0)? {
                    if !ca.is_empty() {
                        direct_ids.insert(ca);
                    }
                }
            }
        }
    }
    #[derive(Clone)]
    struct SendHead {
        message_id: String,
        dispatch_state: String,
        queued_message_id: Option<String>,
        submitted_sequence: Option<i64>,
        provider_item_id: Option<String>,
        positions: Vec<i64>,
    }
    let mut by_message_id: HashMap<String, SendHead> = HashMap::new();
    let mut matched_ids = HashSet::new();
    let read_heads = |clause: &str, extra_param: &str| -> Result<Vec<SendHead>, ReadError> {
        let at_item = "(SELECT sequence FROM journal_items item
            WHERE item.session_id=send.session_id AND item.epoch=send.epoch AND item.item_id=";
        let sql = format!(
            "SELECT send.message_id, send.dispatch_state,
               (CASE WHEN json_valid(send.payload_json) THEN json_extract(send.payload_json,'$.queuedMessageId') END),
               send.submitted_sequence, send.provider_item_id,
               {at_item}send.item_id AND item.hidden=0),
               {at_item}send.provider_item_id AND item.hidden=0),
               {at_item}(CASE WHEN json_valid(send.payload_json) THEN json_extract(send.payload_json,'$.answeredInTurn.turnItemId') END) AND item.hidden=0)
             FROM journal_submission_attempts send
             WHERE send.session_id=? AND send.epoch=? AND send.current=1 AND send.dispatch_state IN ('accepted','rejected')
               {clause}"
        );
        let mut stmt = conn.prepare_cached(&sql)?;
        let mut rows = stmt.query(params![session, epoch, extra_param])?;
        let mut res = Vec::new();
        while let Some(row) = rows.next()? {
            let mid = row.get::<_, String>(0)?;
            let ds = row.get::<_, String>(1)?;
            let qid = row.get::<_, Option<String>>(2)?;
            let sseq = row.get::<_, Option<i64>>(3)?;
            let pid = row.get::<_, Option<String>>(4)?;
            let mut positions = Vec::new();
            for col in 5..=7 {
                if let Some(n) = row.get::<_, Option<i64>>(col)? {
                    positions.push(n);
                }
            }
            res.push(SendHead {
                message_id: mid,
                dispatch_state: ds,
                queued_message_id: qid,
                submitted_sequence: sseq,
                provider_item_id: pid,
                positions,
            });
        }
        Ok(res)
    };
    let direct_json = serde_json::to_string(&direct_ids.into_iter().collect::<Vec<_>>())
        .unwrap_or_else(|_| "[]".to_owned());
    for s in read_heads(
        "AND message_id IN (SELECT value FROM json_each(?))",
        &direct_json,
    )? {
        matched_ids.insert(s.message_id.clone());
        if let Some(ref q) = s.queued_message_id {
            matched_ids.insert(q.clone());
        }
        by_message_id.insert(s.message_id.clone(), s);
    }
    for oid in &unique_ids {
        if matched_ids.contains(oid) {
            continue;
        }
        for s in read_heads(
            "AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.queuedMessageId') END)=?",
            oid,
        )? {
            by_message_id.insert(s.message_id.clone(), s);
        }
    }

    let mut earliest: Option<i64> = None;
    let note = |earliest: &mut Option<i64>, seq: i64| {
        if seq > floor && seq < before_sequence && earliest.is_none_or(|e| seq < e) {
            *earliest = Some(seq);
        }
    };
    let mut opener_stmt = conn.prepare_cached(
        "SELECT sequence FROM journal_items INDEXED BY journal_items_opener
         WHERE session_id=? AND epoch=? AND opener_item_id=? AND opener_item_id IS NOT NULL
           AND hidden=0 AND root=1 AND turn_id IS NOT NULL AND sequence>? AND sequence<?
         ORDER BY sequence ASC LIMIT 1",
    )?;
    let mut probed = HashSet::new();
    for send in by_message_id.values() {
        for &pos in &send.positions {
            note(&mut earliest, pos);
        }
        if send.dispatch_state == "rejected" {
            if let Some(sseq) = send.submitted_sequence {
                if sseq >= floor && sseq < before_sequence {
                    note(&mut earliest, sseq.max(floor + 1));
                }
            }
        }
        if earliest == Some(floor + 1) {
            return Ok(earliest);
        }
        if send.dispatch_state != "accepted" {
            continue;
        }
        let upper = earliest.unwrap_or(before_sequence);
        let mut keys = vec![submission_key(&send.message_id)];
        if let Some(ref pid) = send.provider_item_id {
            keys.push(pid.clone());
        }
        for k in keys {
            if !probed.insert(k.clone()) {
                continue;
            }
            let seq_opt: Option<i64> = opener_stmt
                .query_row(params![session, epoch, k, floor, upper], |r| r.get(0))
                .optional()?;
            if let Some(seq) = seq_opt {
                note(&mut earliest, seq);
                if earliest == Some(floor + 1) {
                    return Ok(earliest);
                }
            }
        }
    }
    Ok(earliest)
}

#[derive(Clone)]
struct QueueCardRow {
    raw: Value,
    message_id: String,
    revision: i64,
    state: String,
    position: f64,
    hold_reason: Option<String>,
    queued_at: Option<(String, i64)>,
    unattended: Option<bool>,
    consumed_as: Option<String>,
    delivery_mode: Option<String>,
    has_command: bool,
    is_mail: bool,
}

#[allow(clippy::too_many_arguments)]
fn parse_queue_card(
    session: &str,
    message_id: String,
    revision: i64,
    state: String,
    position: f64,
    payload_json: &str,
    owner_json: Option<&str>,
    include_fingerprint: bool,
) -> Result<QueueCardRow, ReadError> {
    let mut card = hydrate_queue_card_owner(parse_json_str(payload_json)?, owner_json);
    card["messageId"] = json!(message_id);
    card["state"] = json!(state);
    card["position"] = json!(position);
    let fp = if include_fingerprint {
        send_body_fingerprint(session, &card["body"])
    } else {
        String::new()
    };
    card["fingerprint"] = json!(fp);
    let hold_reason = card["holdReason"].as_str().map(str::to_owned);
    let queued_at = match (
        card["queuedAt"]["epoch"].as_str(),
        card["queuedAt"]["sequence"].as_i64(),
    ) {
        (Some(ep), Some(seq)) => Some((ep.to_owned(), seq)),
        _ => None,
    };
    let unattended = card["unattended"].as_bool();
    let consumed_as = card["consumedAs"].as_str().map(str::to_owned);
    let delivery_mode = card["deliveryMode"].as_str().map(str::to_owned);
    let has_command = card["body"].get("command").is_some_and(|v| !v.is_null());
    let is_mail = card["body"]["from"]["orchestration"]["message"].as_str() == Some("mail-notice");
    Ok(QueueCardRow {
        raw: card,
        message_id,
        revision,
        state,
        position,
        hold_reason,
        queued_at,
        unattended,
        consumed_as,
        delivery_mode,
        has_command,
        is_mail,
    })
}

fn live_queue_rows(
    conn: &Connection,
    session: &str,
    epoch: &str,
) -> Result<Vec<QueueCardRow>, ReadError> {
    let mut stmt = conn.prepare_cached(
        "SELECT message_id, revision, state, position, payload_json, item_owner_json
         FROM journal_queue_cards
         WHERE session_id=? AND epoch=? AND state IN ('waiting','returned')
         ORDER BY position, message_id",
    )?;
    let mut rows = stmt.query(params![session, epoch])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let mid = row.get::<_, String>(0)?;
        let rev = row.get::<_, i64>(1)?;
        let state = row.get::<_, String>(2)?;
        let pos = row.get::<_, f64>(3)?;
        let pj = row.get::<_, String>(4)?;
        let oj = row.get::<_, Option<String>>(5)?;
        out.push(parse_queue_card(
            session,
            mid,
            rev,
            state,
            pos,
            &pj,
            oj.as_deref(),
            true,
        )?);
    }
    Ok(out)
}

fn owed_dispatched_cards(
    conn: &Connection,
    session: &str,
    epoch: &str,
    only_queued: bool,
) -> Result<Vec<QueueCardRow>, ReadError> {
    let mut stmt = conn.prepare_cached(
        "SELECT card.message_id, card.revision, card.state, card.position, card.payload_json, card.item_owner_json,
                attempt.message_id, attempt.payload_json
         FROM journal_submission_attempts AS attempt INDEXED BY journal_submission_recovery
         JOIN journal_queue_cards AS card ON card.session_id=attempt.session_id
           AND card.epoch=attempt.epoch AND card.message_id=attempt.admission_family_id
         WHERE attempt.session_id=? AND attempt.epoch=? AND attempt.current=1
           AND (attempt.dispatch_state='pending' OR (attempt.dispatch_state='unknown' AND attempt.recovered=0))
           AND card.state='dispatched'",
    )?;
    let mut rows = stmt.query(params![session, epoch])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let mid = row.get::<_, String>(0)?;
        let rev = row.get::<_, i64>(1)?;
        let state = row.get::<_, String>(2)?;
        let pos = row.get::<_, f64>(3)?;
        let pj = row.get::<_, String>(4)?;
        let oj = row.get::<_, Option<String>>(5)?;
        let attempt_id = row.get::<_, String>(6)?;
        let attempt_raw = row.get::<_, String>(7)?;
        let attempt = parse_json_str(&attempt_raw)?;
        let card = parse_queue_card(session, mid, rev, state, pos, &pj, oj.as_deref(), true)?;
        if card.consumed_as.as_deref() == Some(attempt_id.as_str())
            && (!only_queued || is_queued_submission(&attempt))
        {
            out.push(card);
        }
    }
    Ok(out)
}

fn read_queue_head(
    conn: &Connection,
    session: &str,
    epoch: &str,
) -> Result<(i64, i64, i64), ReadError> {
    conn.query_row(
        "SELECT last_sequence, queue_revision,
           CASE WHEN queue_clear_operation_id IS NULL THEN 0 ELSE COALESCE(queue_clear_sequence, 0) END
         FROM journal_chat_state WHERE session_id=? AND epoch=?",
        params![session, epoch],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .optional()?
    .ok_or_else(|| ReadError::Message("journal queue read targets a retired chat epoch".to_owned()))
}

fn read_queue_failure(
    conn: &Connection,
    session: &str,
    epoch: &str,
) -> Result<(i64, Option<String>), ReadError> {
    let mut stmt = conn.prepare_cached(
        "WITH newest AS (
           SELECT source.sequence, source.sequence_index FROM journal_items source INDEXED BY journal_items_queue_eligible_turn
           WHERE source.session_id=?1 AND source.epoch=?2 AND source.hidden=0 AND source.turn_marker=1
             AND (source.queue_command_turn=0 OR source.queue_failed_outcome=0 OR source.queue_failed_at>0)
           ORDER BY source.sequence DESC, source.sequence_index DESC LIMIT 1)
         SELECT source.item_id, source.queue_failed_at, source.queue_failure_witnessed_through,
                head.queue_failure_boundary
         FROM newest CROSS JOIN journal_items source
         JOIN journal_chat_state head ON head.session_id=source.session_id AND head.epoch=source.epoch
         WHERE source.session_id=?1 AND source.epoch=?2 AND source.hidden=0 AND source.turn_marker=1
           AND source.sequence=newest.sequence AND source.sequence_index=newest.sequence_index
           AND (source.queue_command_turn=0 OR source.queue_failed_outcome=0 OR source.queue_failed_at>0) LIMIT 200",
    )?;
    let mut rows = stmt.query(params![session, epoch])?;
    let mut winner: Option<(String, i64, i64, i64)> = None;
    while let Some(row) = rows.next()? {
        let item_id = row.get::<_, String>(0)?;
        let fa = row.get::<_, i64>(1)?;
        let wt = row.get::<_, i64>(2)?;
        let fb = row.get::<_, i64>(3)?;
        if winner.as_ref().is_none_or(|w| item_id > w.0) {
            winner = Some((item_id, fa, wt, fb));
        }
    }
    let Some((item_id, failed_at, witnessed, boundary)) = winner else {
        return Ok((0, None));
    };
    if failed_at == 0 {
        return Ok((0, None));
    }
    let effective = if boundary > witnessed {
        failed_at.max(boundary)
    } else {
        failed_at
    };
    Ok((effective, Some(item_id)))
}

fn turn_has_usage_limit(
    conn: &Connection,
    session: &str,
    epoch: &str,
    turn_item_id: &str,
) -> Result<bool, ReadError> {
    let hit: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM journal_items INDEXED BY journal_items_stop_turn
             WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status'
               AND turn_item_id=? AND turn_item_id IS NOT NULL
               AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.failure.kind') END)='usageLimitReached'
             ORDER BY sequence ASC, sequence_index ASC, ordinal ASC LIMIT 1",
            params![session, epoch, turn_item_id],
            |row| row.get(0),
        )
        .optional()?;
    Ok(hit.is_some())
}

fn derive_queue_pauses(
    conn: &Connection,
    session: &str,
    epoch: &str,
    reopen_floor: Option<(&str, i64)>,
    rows: &[QueueCardRow],
) -> Result<Vec<Value>, ReadError> {
    let head = conn
        .query_row(
            "SELECT queue_latest_stop_json, queue_manual_stop_json,
               queue_resumed_sequence, queue_reopened_sequence, queue_clear_sequence,
               queue_clear_operation_id, queue_clear_lifted,
               (SELECT accepted_sequence FROM journal_submission_attempts
                 WHERE session_id=head.session_id AND epoch=head.epoch AND dispatch_state='accepted'
                   AND accepted_sequence IS NOT NULL ORDER BY accepted_sequence DESC LIMIT 1),
               (SELECT accepted_sequence FROM journal_submission_attempts
                 WHERE session_id=head.session_id AND epoch=head.epoch AND dispatch_state='accepted'
                   AND accepted_sequence IS NOT NULL AND admitted_personal=1
                 ORDER BY accepted_sequence DESC LIMIT 1)
             FROM journal_chat_state head WHERE session_id=? AND epoch=?",
            params![session, epoch],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, Option<i64>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, i64>(6)?,
                    row.get::<_, Option<i64>>(7)?,
                    row.get::<_, Option<i64>>(8)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| {
            ReadError::Message("journal queue pause targets a retired chat epoch".to_owned())
        })?;
    let (
        latest_stop_j,
        manual_stop_j,
        resumed_seq,
        reopened_seq,
        clear_seq,
        clear_op_id,
        clear_lifted,
        latest_acc,
        latest_person_acc,
    ) = head;
    let latest_accepted = latest_acc.unwrap_or(0);
    let latest_person = latest_person_acc.unwrap_or(0);
    let latest_stop: Option<Value> = latest_stop_j
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok());
    let manual_stop: Option<Value> = match manual_stop_j.as_deref() {
        Some(s) => serde_json::from_str(s).ok(),
        None => latest_stop
            .as_ref()
            .filter(|s| s["event"]["reason"].as_str() == Some("user-stop"))
            .cloned(),
    };
    let mut pauses: Vec<Value> = Vec::new();
    if let Some(ref st) = manual_stop {
        let seq = st["sequence"].as_i64().unwrap_or(0);
        if seq > latest_person.max(resumed_seq) {
            pauses
                .push(json!({ "reason": "stopped", "since": { "epoch": epoch, "sequence": seq } }));
        }
    }
    let (failed_at, turn_item_id) = read_queue_failure(conn, session, epoch)?;
    let failed = if failed_at > 0 && failed_at >= resumed_seq {
        failed_at
    } else {
        0
    };
    if failed > 0 {
        let usage_limit = match turn_item_id.as_deref() {
            Some(tid) => turn_has_usage_limit(conn, session, epoch, tid)?,
            None => false,
        };
        let mut p = json!({ "reason": "failed", "since": { "epoch": epoch, "sequence": failed } });
        if !usage_limit {
            p["mailRuns"] = json!(true);
        }
        pauses.push(p);
    }

    let eligible_cards: Vec<&QueueCardRow> = rows
        .iter()
        .filter(|c| c.state == "waiting" && c.hold_reason.is_none())
        .collect();
    let card_ids: Vec<&str> = eligible_cards
        .iter()
        .map(|c| c.message_id.as_str())
        .collect();
    let clear_members: HashSet<String> = if clear_op_id.is_some() && !card_ids.is_empty() {
        let mut set = HashSet::new();
        let mut stmt = conn.prepare_cached(
            "SELECT member.message_id FROM json_each(?) wanted
             CROSS JOIN journal_queue_clear_members member
             WHERE member.session_id=? AND member.epoch=? AND member.message_id=wanted.value",
        )?;
        let batch = serde_json::to_string(&card_ids).unwrap_or_else(|_| "[]".to_owned());
        let mut mrows = stmt.query(params![batch, session, epoch])?;
        while let Some(r) = mrows.next()? {
            set.insert(r.get(0)?);
        }
        set
    } else {
        HashSet::new()
    };

    let held_since = |seq: i64, card: &QueueCardRow| {
        let acc = if card.unattended == Some(false) {
            latest_person
        } else {
            latest_accepted
        };
        seq > acc.max(resumed_seq)
    };
    let queued_before = |since_seq: i64, card: &QueueCardRow, ignore_mail: bool| {
        if ignore_mail && card.is_mail {
            return false;
        }
        match card.queued_at {
            None => true,
            Some((ref ep, qseq)) => ep != epoch || qseq < since_seq,
        }
    };

    if clear_op_id.is_some() && clear_lifted == 0 {
        let cseq = clear_seq.unwrap_or(0);
        let mids: Vec<&str> = eligible_cards
            .iter()
            .filter(|c| clear_members.contains(&c.message_id) && held_since(cseq, c))
            .map(|c| c.message_id.as_str())
            .collect();
        if !mids.is_empty() {
            pauses.push(json!({
                "reason": "cleared",
                "since": { "epoch": epoch, "sequence": cseq },
                "messageIds": mids,
            }));
        }
    }
    let floor_seq = reopen_floor
        .filter(|(ep, _)| *ep == epoch)
        .map_or(0, |(_, s)| s);
    let rseq = reopened_seq.max(floor_seq);
    if rseq > 0 {
        let mids: Vec<&str> = eligible_cards
            .iter()
            .filter(|c| queued_before(rseq, c, false) && held_since(rseq, c))
            .map(|c| c.message_id.as_str())
            .collect();
        if !mids.is_empty() {
            pauses.push(json!({
                "reason": "restarted",
                "since": { "epoch": epoch, "sequence": rseq },
                "messageIds": mids,
            }));
        }
    }
    Ok(pauses)
}

fn pause_holds_card(pause: &Value, card: &QueueCardRow) -> bool {
    if card.state != "waiting" || card.hold_reason.is_some() {
        return false;
    }
    let reason = pause["reason"].as_str().unwrap_or("");
    let mail_runs = pause["mailRuns"].as_bool() == Some(true);
    if (reason == "stopped" || mail_runs) && card.is_mail {
        return false;
    }
    if let Some(arr) = pause["messageIds"].as_array() {
        if !arr.iter().any(|v| v.as_str() == Some(&card.message_id)) {
            return false;
        }
    }
    if reason == "failed" {
        return true;
    }
    if reason == "cleared" {
        return pause.get("messageIds").is_some_and(|v| !v.is_null());
    }
    let since = &pause["since"];
    if since.is_null() {
        return true;
    }
    match card.queued_at {
        None => true,
        Some((ref ep, qseq)) => {
            since["epoch"].as_str() != Some(ep) || qseq < since["sequence"].as_i64().unwrap_or(0)
        }
    }
}

#[allow(clippy::too_many_arguments)]
/// The `facts.mail` custody pairs: each sender's JSON key and its owed state.
pub(crate) fn custody_facts(facts: &Value) -> Vec<(String, String)> {
    facts["mail"]
        .as_array()
        .map(|pairs| {
            pairs
                .iter()
                .filter_map(|pair| {
                    Some((pair[0].as_str()?.to_owned(), pair[1].as_str()?.to_owned()))
                })
                .collect()
        })
        .unwrap_or_default()
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn select_queue_card(
    conn: &Connection,
    session: &str,
    epoch: &str,
    reopen_floor: Option<(&str, i64)>,
    now: i64,
    automatic: bool,
    steer: bool,
    mail_only: bool,
    mail: &[(String, String)],
) -> Result<Option<Value>, ReadError> {
    let rows = live_queue_rows(conn, session, epoch)?;
    let pauses = derive_queue_pauses(conn, session, epoch, reopen_floor, &rows)?;
    let mut past_unavailable_mail = false;
    for c in rows {
        if automatic {
            let held: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM journal_edit_leases
                 WHERE session_id=? AND epoch=? AND message_id=? AND card_revision=? AND expires_at>?)",
                params![session, epoch, c.message_id, c.revision, now as f64],
                |row| row.get(0),
            )?;
            if held {
                break;
            }
        }
        if c.state != "waiting"
            || c.hold_reason.is_some()
            || pauses.iter().any(|p| pause_holds_card(p, &c))
        {
            continue;
        }
        let joins = c.delivery_mode.as_deref() == Some("steer") || c.is_mail;
        if steer && (c.has_command || !joins) {
            continue;
        }
        if mail_only && !c.is_mail {
            return Ok(None);
        }
        if past_unavailable_mail && c.is_mail {
            continue;
        }
        if c.is_mail {
            let key = serde_json::to_string(&c.raw["body"]["from"])
                .map_err(|_| ReadError::Unsupported)?;
            match mail.iter().find(|(sender, _)| *sender == key) {
                None => return Ok(None),
                Some((_, owed)) if owed == "unavailable" => {
                    past_unavailable_mail = true;
                    continue;
                }
                Some(_) => {}
            }
        }
        return Ok(Some(c.raw));
    }
    Ok(None)
}

pub fn read_queue_basic(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    let kind = req_str(op, "kind")?;
    let res = match kind {
        "list" => {
            let mut rows = live_queue_rows(conn, session, epoch)?;
            for card in owed_dispatched_cards(conn, session, epoch, true)? {
                rows.push(card);
            }
            rows.sort_by(|a, b| {
                a.position
                    .partial_cmp(&b.position)
                    .unwrap_or(Ordering::Equal)
                    .then_with(|| a.message_id.cmp(&b.message_id))
            });
            let cards: Vec<Value> = rows
                .into_iter()
                .map(|c| {
                    let mut v = c.raw;
                    v["rowRevision"] = json!(c.revision);
                    v
                })
                .collect();
            json!({ "kind": kind, "cards": cards })
        }
        "get" => {
            let msg_id = req_str(op, "messageId")?;
            let row = conn
                .query_row(
                    "SELECT message_id, revision, state, position, payload_json, item_owner_json
                     FROM journal_queue_cards WHERE session_id=? AND epoch=? AND message_id=?",
                    params![session, epoch, msg_id],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, i64>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, f64>(3)?,
                            row.get::<_, String>(4)?,
                            row.get::<_, Option<String>>(5)?,
                        ))
                    },
                )
                .optional()?;
            let card = match row {
                Some((mid, rev, state, pos, pj, oj)) => Some(
                    parse_queue_card(session, mid, rev, state, pos, &pj, oj.as_deref(), true)?.raw,
                ),
                None => None,
            };
            json!({ "kind": kind, "card": card })
        }
        "revision" => {
            let (_, queue_rev, _) = read_queue_head(conn, session, epoch)?;
            json!({ "kind": kind, "revision": format!("{epoch}:{queue_rev}") })
        }
        "cleared-through" => {
            let (_, _, cleared_through) = read_queue_head(conn, session, epoch)?;
            json!({ "kind": kind, "sequence": cleared_through })
        }
        "next-input-card" => {
            let reopen_floor = match (
                op["facts"]["reopenFloor"]["epoch"].as_str(),
                op["facts"]["reopenFloor"]["sequence"].as_i64(),
            ) {
                (Some(e), Some(s)) => Some((e, s)),
                _ => None,
            };
            let now = op["now"].as_i64().unwrap_or(0);
            let automatic = op["automatic"].as_bool().unwrap_or(true);
            let steer = op["steer"].as_bool().unwrap_or(false);
            let mail = custody_facts(&op["facts"]);
            let picked = select_queue_card(
                conn,
                session,
                epoch,
                reopen_floor,
                now,
                automatic,
                steer,
                false,
                &mail,
            )?;
            json!({ "kind": kind, "card": picked })
        }
        "failure-holds" => {
            let reopen_floor = match (
                op["facts"]["reopenFloor"]["epoch"].as_str(),
                op["facts"]["reopenFloor"]["sequence"].as_i64(),
            ) {
                (Some(e), Some(s)) => Some((e, s)),
                _ => None,
            };
            let pauses = derive_queue_pauses(conn, session, epoch, reopen_floor, &[])?;
            let held = pauses
                .iter()
                .any(|p| p["reason"] == "failed" && p["mailRuns"].as_bool() != Some(true));
            json!({ "kind": kind, "held": held })
        }
        "edit-held" => {
            let now = req_i64(op, "now")?;
            let msg_id = req_str(op, "messageId")?;
            let held: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM journal_edit_leases AS lease
                 JOIN journal_queue_cards AS card
                   ON card.session_id=lease.session_id AND card.epoch=lease.epoch
                   AND card.message_id=lease.message_id AND card.revision=lease.card_revision
                 WHERE lease.session_id=? AND lease.epoch=? AND lease.message_id=? AND lease.expires_at>?)",
                params![session, epoch, msg_id, now as f64],
                |row| row.get(0),
            )?;
            json!({ "kind": kind, "held": held })
        }
        "returned" => {
            let now = req_i64(op, "now")?;
            let mut stmt = conn.prepare_cached(
                "SELECT card.message_id, card.revision, card.state, card.position, card.payload_json, card.item_owner_json,
                   EXISTS(SELECT 1 FROM journal_edit_leases AS lease
                     WHERE lease.session_id=card.session_id AND lease.epoch=card.epoch
                       AND lease.message_id=card.message_id AND lease.card_revision=card.revision
                       AND lease.expires_at>?) AS edit_held,
                   (SELECT attempt.submitted_at FROM journal_submission_attempts AS attempt
                     WHERE attempt.session_id=card.session_id AND attempt.epoch=card.epoch
                       AND attempt.message_id=card.message_id AND attempt.current=1) AS submitted_at
                 FROM journal_queue_cards AS card INDEXED BY journal_queue_order
                 WHERE card.session_id=? AND card.epoch=? AND card.state IN ('waiting','returned')
                   AND card.state='returned'
                 ORDER BY card.position, card.message_id",
            )?;
            let mut rows = stmt.query(params![now as f64, session, epoch])?;
            let mut cards = Vec::new();
            while let Some(row) = rows.next()? {
                let mid = row.get::<_, String>(0)?;
                let rev = row.get::<_, i64>(1)?;
                let state = row.get::<_, String>(2)?;
                let pos = row.get::<_, f64>(3)?;
                let pj = row.get::<_, String>(4)?;
                let oj = row.get::<_, Option<String>>(5)?;
                let edit_held = row.get::<_, i64>(6)? != 0;
                let submitted_at = row.get::<_, Option<i64>>(7)?;
                let parsed =
                    parse_queue_card(session, mid, rev, state, pos, &pj, oj.as_deref(), true)?;
                let mut obj = Map::new();
                obj.insert("card".to_owned(), parsed.raw);
                obj.insert("editHeld".to_owned(), json!(edit_held));
                if let Some(sa) = submitted_at {
                    obj.insert("submittedAt".to_owned(), json!(sa));
                }
                cards.push(Value::Object(obj));
            }
            json!({ "kind": kind, "cards": cards })
        }
        "pauses" => {
            let reopen_floor = match (
                op["facts"]["reopenFloor"]["epoch"].as_str(),
                op["facts"]["reopenFloor"]["sequence"].as_i64(),
            ) {
                (Some(e), Some(s)) => Some((e, s)),
                _ => None,
            };
            let rows = live_queue_rows(conn, session, epoch)?;
            let pauses = derive_queue_pauses(conn, session, epoch, reopen_floor, &rows)?;
            json!({ "kind": kind, "pauses": pauses })
        }
        "user-stop-in-force" => {
            let head = conn
                .query_row(
                    "SELECT queue_latest_stop_json, queue_manual_stop_json, queue_resumed_sequence,
                       (SELECT accepted_sequence FROM journal_submission_attempts
                         WHERE session_id=head.session_id AND epoch=head.epoch AND dispatch_state='accepted'
                           AND accepted_sequence IS NOT NULL AND admitted_personal=1
                         ORDER BY accepted_sequence DESC LIMIT 1)
                     FROM journal_chat_state head WHERE session_id=? AND epoch=?",
                    params![session, epoch],
                    |row| {
                        Ok((
                            row.get::<_, Option<String>>(0)?,
                            row.get::<_, Option<String>>(1)?,
                            row.get::<_, i64>(2)?,
                            row.get::<_, Option<i64>>(3)?,
                        ))
                    },
                )
                .optional()?
                .ok_or_else(|| {
                    ReadError::Message("journal queue pause targets a retired chat epoch".to_owned())
                })?;
            let (ls_j, ms_j, resumed, person_acc) = head;
            let latest_stop: Option<Value> =
                ls_j.as_deref().and_then(|s| serde_json::from_str(s).ok());
            let manual: Option<Value> = match ms_j.as_deref() {
                Some(s) => serde_json::from_str(s).ok(),
                None => latest_stop.filter(|s| s["event"]["reason"].as_str() == Some("user-stop")),
            };
            let stop = manual.filter(|s| {
                s["sequence"].as_i64().unwrap_or(0) > person_acc.unwrap_or(0).max(resumed)
            });
            json!({ "kind": kind, "stop": stop })
        }
        "reopen-mark" => {
            let waiting: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM journal_queue_cards INDEXED BY journal_queue_order
                     WHERE session_id=? AND epoch=? AND state IN ('waiting','returned') AND state='waiting' LIMIT 1",
                    params![session, epoch],
                    |row| row.get(0),
                )
                .optional()?;
            let awaits = waiting.is_some()
                || !owed_dispatched_cards(conn, session, epoch, false)?.is_empty();
            let (last_seq, _, _) = read_queue_head(conn, session, epoch)?;
            json!({ "kind": kind, "awaits": awaits, "since": last_seq + 1 })
        }
        _ => return Err(ReadError::Unsupported),
    };
    Ok(json!({ "kind": "queue", "result": res }))
}

pub fn read_mail_observation(
    conn: &Connection,
    session: &str,
    epoch: &str,
    attempt: &Value,
) -> Result<Value, ReadError> {
    let attempt_session = req_str(attempt, "session_id")?;
    if attempt_session != session {
        return Err(ReadError::Message(
            "mail observation targets another session".to_owned(),
        ));
    }
    let op_id = req_str(attempt, "operation_id")?;
    let mailbox_handle = req_str(attempt, "mailbox_handle")?;
    let message_id = req_str(attempt, "message_id")?;

    let card_row = conn
        .query_row(
            "SELECT message_id, revision, state, position, payload_json, item_owner_json
             FROM journal_queue_cards WHERE session_id=? AND epoch=? AND message_id=?",
            params![session, epoch, op_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, f64>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<String>>(5)?,
                ))
            },
        )
        .optional()?;
    let card = match card_row {
        Some((mid, rev, state, pos, pj, oj)) => Some(parse_queue_card(
            session,
            mid,
            rev,
            state,
            pos,
            &pj,
            oj.as_deref(),
            true,
        )?),
        None => None,
    };

    let mut sub = match card.as_ref().and_then(|c| c.consumed_as.as_deref()) {
        Some(cid) => query_submission_by_id(conn, session, epoch, cid)?,
        None => query_submission_by_id(conn, session, epoch, op_id)?,
    };
    if card.is_none() && sub.is_none() {
        for linked in query_linked_inputs(conn, session, epoch, op_id)? {
            if linked["queuedMessageId"].as_str() == Some(op_id)
                && sub.as_ref().is_none_or(|s| {
                    linked["submittedSequence"].as_i64().unwrap_or(0)
                        >= s["submittedSequence"].as_i64().unwrap_or(0)
                })
            {
                sub = Some(linked);
            }
        }
    }

    let mut state_val =
        compute_mail_answer(conn, session, epoch, op_id, card.as_ref(), sub.as_ref())?;
    let mut body_val: Value = Value::Null;
    if state_val["kind"].as_str() == Some("accepted") {
        if let Some(ref s) = sub {
            let cid = s["clientMessageId"].as_str().unwrap_or("");
            let sseq = s["submittedSequence"].as_i64().unwrap_or(-1);
            let adm: Option<Option<String>> = conn
                .query_row(
                    "SELECT admission_body_json FROM journal_submission_attempts
                     WHERE session_id=? AND epoch=? AND message_id=? AND current=1 AND submitted_sequence=?",
                    params![session, epoch, cid, sseq],
                    |row| row.get(0),
                )
                .optional()?;
            if let Some(Some(raw)) = adm {
                if let Ok(v) = serde_json::from_str::<Value>(&raw) {
                    if v["kind"].as_str() == Some("message")
                        && v["role"].as_str().is_some()
                        && v["blocks"].is_array()
                    {
                        body_val = v;
                    }
                }
            }
        }
    }
    let matches_card = match &card {
        None => true,
        Some(c) => {
            let orch = &c.raw["body"]["from"]["orchestration"];
            let same_mailbox = orch["mailbox"].as_str() == Some(mailbox_handle);
            let msg_matches = orch["messages"].as_array().map_or(0, |arr| {
                arr.iter()
                    .filter(|m| m["messageId"].as_str() == Some(message_id))
                    .count()
            }) == 1;
            same_mailbox && msg_matches
        }
    };
    let cause =
        if state_val["kind"].as_str() == Some("withdrawn") || (card.is_none() && sub.is_none()) {
            read_mail_withdrawal(conn, session, epoch, mailbox_handle, message_id, op_id)
        } else {
            "unknown"
        };
    let withdrawal = if cause == "person" || matches_card {
        cause
    } else {
        "unknown"
    };
    if card.is_none() && sub.is_none() && withdrawal != "unknown" {
        state_val = json!({ "kind": "withdrawn" });
    }
    Ok(json!({
        "kind": "mail-observation",
        "observation": {
            "epoch": epoch,
            "state": state_val,
            "body": body_val,
            "withdrawal": withdrawal,
        }
    }))
}

fn compute_mail_answer(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op_id: &str,
    card: Option<&QueueCardRow>,
    sub: Option<&Value>,
) -> Result<Value, ReadError> {
    if let Some(c) = card {
        if c.state == "withdrawn" {
            return Ok(json!({ "kind": "withdrawn" }));
        }
        if c.state != "dispatched" {
            return Ok(json!({ "kind": "waiting" }));
        }
    }
    if let Some(s) = sub {
        if s.get("queuedMessageId")
            .is_some_and(|v| !v.is_null() && v.as_str() != Some(op_id))
        {
            return Ok(json!({ "kind": "unknown" }));
        }
        if card.is_some_and(|c| c.consumed_as.is_some())
            && s["queuedMessageId"].as_str() != Some(op_id)
        {
            return Ok(json!({ "kind": "unknown" }));
        }
        match s["dispatchState"].as_str() {
            Some("accepted") => return Ok(json!({ "kind": "accepted" })),
            Some("pending") => {
                return Ok(if s.get("handedOverAt").is_none_or(Value::is_null) {
                    json!({ "kind": "waiting" })
                } else {
                    json!({ "kind": "waiting", "handingOver": true })
                });
            }
            Some("unknown") => return Ok(json!({ "kind": "unknown" })),
            _ => {}
        }
        if s.get("queuedMessageId").is_some_and(|v| !v.is_null()) {
            return Ok(if card.is_some() {
                json!({ "kind": "waiting" })
            } else {
                json!({ "kind": "withdrawn" })
            });
        }
        let cid = s["clientMessageId"].as_str().unwrap_or("");
        let seq: Option<i64> = conn
            .query_row(
                "SELECT sequence FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?",
                params![session, epoch, submission_key(cid)],
                |r| r.get(0),
            )
            .optional()?;
        let recovered = match seq {
            Some(at) => {
                let acc_handover: i64 = conn
                    .query_row(
                        "SELECT accepted_handover_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?",
                        params![session, epoch],
                        |r| r.get(0),
                    )
                    .optional()?
                    .unwrap_or(0);
                let (_, _, cleared_through) = read_queue_head(conn, session, epoch)?;
                acc_handover > at || cleared_through > at
            }
            None => false,
        };
        return Ok(json!({
            "kind": "rejected",
            "cancelled": dispatch_was_withdrawn(Some(s)),
            "recovered": recovered,
        }));
    }
    if card.is_some() {
        return Ok(json!({ "kind": "unknown" }));
    }
    let receipt = conn
        .query_row(
            "SELECT session_id, method, fingerprint, status, result_json, rejection_json
             FROM agent_session_command_receipts
             WHERE operation_id=? AND caller_key='global'",
            [op_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                ))
            },
        )
        .optional()?;
    match receipt {
        None => Ok(json!({ "kind": "absent" })),
        Some((sid, _, _, status, rj, rej)) => {
            if (status == "accepted" && (rej.is_some() || rj.is_none()))
                || (status == "rejected" && (rj.is_some() || rej.is_none()))
            {
                return Ok(json!({ "kind": "unreadable" }));
            }
            if status == "rejected" && sid == session {
                Ok(json!({ "kind": "refused" }))
            } else {
                Ok(json!({ "kind": "unknown" }))
            }
        }
    }
}

fn canonical_json_str(value: &Value) -> String {
    match value {
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {
            serde_json::to_string(value).unwrap_or_else(|_| "null".to_owned())
        }
        Value::Array(items) => {
            let parts: Vec<String> = items.iter().map(canonical_json_str).collect();
            format!("[{}]", parts.join(","))
        }
        Value::Object(map) => {
            let mut entries: Vec<(&String, &Value)> = map.iter().collect();
            entries.sort_by_key(|(k, _)| *k);
            let parts: Vec<String> = entries
                .into_iter()
                .map(|(k, v)| {
                    format!(
                        "{}:{}",
                        serde_json::to_string(k).unwrap_or_default(),
                        canonical_json_str(v)
                    )
                })
                .collect();
            format!("{{{}}}", parts.join(","))
        }
    }
}

fn read_mail_withdrawal(
    conn: &Connection,
    session: &str,
    epoch: &str,
    mailbox: &str,
    message: &str,
    op_id: &str,
) -> &'static str {
    let domain_fp = {
        let mut h = Sha256::new();
        h.update(
            canonical_json_str(&json!({
                "domain": "orchestration-mail-withdrawal",
                "sessionId": session,
                "fields": {
                    "mailbox": mailbox,
                    "message": message,
                    "session": session,
                    "operation": op_id,
                    "epoch": epoch,
                }
            }))
            .as_bytes(),
        );
        format!("{:x}", h.finalize())
    };
    let caller_key = format!("trusted-local:orchestration:mail-withdrawal:{domain_fp}");
    let method = "agentSession.queuedMessageDelete";
    let fp = {
        let mut h = Sha256::new();
        h.update(
            canonical_json_str(&json!({
                "method": method,
                "sessionId": session,
                "fields": { "messageId": op_id }
            }))
            .as_bytes(),
        );
        format!("{:x}", h.finalize())
    };
    let system_legacy = format!("trusted-local:orchestration:session:{session}");
    let sql = "SELECT session_id, caller_key, method, fingerprint, status, result_json, rejection_json
               FROM agent_session_command_receipts WHERE caller_key=?1
               UNION ALL
               SELECT session_id, caller_key, method, fingerprint, status, result_json, rejection_json
               FROM agent_session_command_receipts
               WHERE session_id=?2 AND method=?3 AND fingerprint=?4 AND caller_key<>?1";
    let Ok(mut stmt) = conn.prepare_cached(sql) else {
        return "unknown";
    };
    let Ok(mut rows) = stmt.query(params![caller_key, session, method, fp]) else {
        return "unknown";
    };
    let mut causes = HashSet::new();
    while let Ok(Some(row)) = rows.next() {
        let Ok(sid) = row.get::<_, String>(0) else {
            return "unknown";
        };
        let Ok(ck) = row.get::<_, String>(1) else {
            return "unknown";
        };
        let Ok(m) = row.get::<_, String>(2) else {
            return "unknown";
        };
        let Ok(rfp) = row.get::<_, String>(3) else {
            return "unknown";
        };
        let Ok(st) = row.get::<_, String>(4) else {
            return "unknown";
        };
        let Ok(rj) = row.get::<_, Option<String>>(5) else {
            return "unknown";
        };
        let Ok(rej) = row.get::<_, Option<String>>(6) else {
            return "unknown";
        };
        if (st == "accepted" && (rej.is_some() || rj.is_none()))
            || (st == "rejected" && (rj.is_some() || rej.is_none()))
        {
            return "unknown";
        }
        if sid != session || m != method || rfp != fp {
            return "unknown";
        }
        if st != "accepted" {
            continue;
        }
        let Ok(res_val) = rj.as_deref().map(serde_json::from_str::<Value>).transpose() else {
            return "unknown";
        };
        let Some(rv) = res_val else { return "unknown" };
        if rv["kind"].as_str() != Some("queued-draft") {
            continue;
        }
        if rv["messageId"].as_str() != Some(op_id) {
            return "unknown";
        }
        if ck.starts_with("trusted-local:orchestration:mail-withdrawal:") && ck != caller_key {
            continue;
        }
        if ck == caller_key || ck == system_legacy {
            causes.insert("system");
        } else if matches!(
            ck.as_str(),
            "trusted-local:runtime" | "trusted-local:desktop" | "trusted-local:mobile"
        ) || !ck.starts_with("trusted-local:")
        {
            causes.insert("person");
        } else {
            return "unknown";
        }
    }
    if causes.len() == 1 {
        causes.into_iter().next().unwrap_or("unknown")
    } else {
        "unknown"
    }
}
