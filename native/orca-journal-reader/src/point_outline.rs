use crate::ipc::ReadError;
use crate::journal_item::{json_bytes, submission_key};
use crate::journal_rules::{
    agent_item_subagent_id, dispatch_was_withdrawn, is_context_clear, is_root_item, parse_json_str,
    read_turn, slice_utf16,
};
use crate::point_items::context_head;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

const AGENT_SESSION_OUTLINE_PREVIEW_MAX_CHARS: usize = 200;
const DEGRADED_PREVIEW_MAX_CHARS: usize = 60;

fn has_index(conn: &Connection, name: &str) -> rusqlite::Result<bool> {
    let exists: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM sqlite_schema WHERE type='index' AND name=?",
            [name],
            |row| row.get(0),
        )
        .optional()?;
    Ok(exists.is_some())
}

pub fn read_conversation_outline(
    conn: &Connection,
    session: &str,
    epoch: &str,
    budget_bytes: i64,
) -> Result<Value, ReadError> {
    let (sequence, revision): (i64, i64) = conn.query_row(
        "SELECT last_sequence, submissions_revision FROM journal_chat_state WHERE session_id=? AND epoch=?",
        params![session, epoch],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;

    let stored: Option<String> = conn
        .query_row(
            "SELECT outline_json FROM journal_outline_cache
             WHERE session_id=? AND epoch=? AND source_sequence=? AND source_revision=? AND budget_bytes=?",
            params![session, epoch, sequence, revision, budget_bytes],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(cached_raw) = stored {
        if let Ok(cached_val) = serde_json::from_str::<Value>(&cached_raw) {
            return Ok(json!({
                "kind": "conversation-outline",
                "outline": cached_val,
            }));
        }
    }

    let sources_sql = if has_index(conn, "journal_items_outline_source")? {
        "SELECT outline_source_json FROM journal_items INDEXED BY journal_items_outline_source
         WHERE session_id=? AND epoch=? AND hidden=0 AND (kind IS NULL OR kind NOT IN ('tool-call','diff'))
           AND outline_source_json IS NOT NULL
         ORDER BY sequence, sequence_index, ordinal"
    } else {
        "SELECT outline_source_json FROM journal_items INDEXED BY journal_items_visible_position
         WHERE session_id=? AND epoch=? AND hidden=0 AND outline_source_json IS NOT NULL
         ORDER BY sequence, sequence_index, ordinal"
    };
    let mut items = Vec::new();
    let mut messages_by_id: HashMap<String, Value> = HashMap::new();
    let mut previews_by_id: HashMap<String, Value> = HashMap::new();
    let mut replies_by_id: HashMap<String, String> = HashMap::new();
    {
        let mut stmt = conn.prepare_cached(sources_sql)?;
        let mut rows = stmt.query(params![session, epoch])?;
        while let Some(row) = rows.next()? {
            let raw = row.get::<_, String>(0)?;
            let src = parse_json_str(&raw)?;
            let item = src["item"].clone();
            let id = item["itemId"].as_str().unwrap_or("").to_owned();
            if src["message"].is_object() {
                messages_by_id.insert(id.clone(), src["message"].clone());
            }
            if src["preview"].is_object() {
                previews_by_id.insert(id.clone(), src["preview"].clone());
            }
            if let Some(reply) = src["reply"].as_str() {
                replies_by_id.insert(id.clone(), reply.to_owned());
            }
            items.push(item);
        }
    }

    let mut submissions = Vec::new();
    {
        let mut stmt = conn.prepare_cached(
            "SELECT outline_json FROM journal_submission_attempts INDEXED BY journal_submission_ordinal
             WHERE session_id=? AND epoch=? AND current=1 ORDER BY ordinal",
        )?;
        let mut rows = stmt.query(params![session, epoch])?;
        while let Some(row) = rows.next()? {
            let raw = row.get::<_, String>(0)?;
            submissions.push(parse_json_str(&raw)?);
        }
    }

    let entries = project_outline_entries(
        &items,
        &submissions,
        &messages_by_id,
        &previews_by_id,
        &replies_by_id,
    );
    let cursor = context_head(conn, session, epoch)?;
    let outline = bound_outline(session, &cursor, &entries, budget_bytes.max(0) as usize);
    let outline_json = serde_json::to_string(&outline).unwrap_or_else(|_| "{}".to_owned());

    Ok(json!({
        "kind": "conversation-outline",
        "outline": outline,
        "cache": {
            "sessionId": session,
            "epoch": epoch,
            "sequence": sequence,
            "revision": revision,
            "budgetBytes": budget_bytes,
            "json": outline_json,
        }
    }))
}

fn project_outline_entries(
    items: &[Value],
    submissions: &[Value],
    messages_by_id: &HashMap<String, Value>,
    previews_by_id: &HashMap<String, Value>,
    replies_by_id: &HashMap<String, String>,
) -> Vec<Value> {
    let mut sequences: HashMap<String, i64> = HashMap::new();
    for item in items {
        if item["body"]["kind"].as_str() == Some("message")
            && item["body"]["role"].as_str() == Some("user")
        {
            if let (Some(id), Some(seq)) = (item["itemId"].as_str(), item["sequence"].as_i64()) {
                sequences.insert(id.to_owned(), seq);
            }
        }
    }
    let stopped: HashSet<String> = submissions
        .iter()
        .filter(|s| dispatch_was_withdrawn(Some(s)))
        .filter_map(|s| s["clientMessageId"].as_str())
        .map(submission_key)
        .collect();

    let structured = project_structured_messages(items, submissions, messages_by_id);
    let delivered_msgs: Vec<Value> = structured
        .into_iter()
        .filter(|m| m["unsent"].as_bool() != Some(true))
        .collect();
    let transcript = project_transcript_messages(delivered_msgs);
    let turn_keys = compute_turn_keys(&transcript, items, submissions);

    let mut replies_by_turn: HashMap<String, String> = HashMap::new();
    for index in (0..transcript.len()).rev() {
        let Some(ref tk) = turn_keys[index] else {
            continue;
        };
        if replies_by_turn.contains_key(tk) {
            continue;
        }
        if let Some(id) = transcript[index]["id"].as_str() {
            if let Some(reply) = replies_by_id.get(id) {
                if !reply.is_empty() {
                    replies_by_turn.insert(tk.clone(), reply.clone());
                }
            }
        }
    }

    let mut entries = Vec::new();
    for (index, message) in transcript.iter().enumerate() {
        let id = message["id"].as_str().unwrap_or("");
        let Some(&sequence) = sequences.get(id) else {
            continue;
        };
        if stopped.contains(id)
            || message["role"].as_str() != Some("user")
            || message.get("orcaNotice").is_some_and(|v| !v.is_null())
            || message.get("from").is_some_and(|v| !v.is_null())
            || !native_chat_row_renders_content(&message["blocks"])
        {
            continue;
        }
        let (preview_text, image_count) =
            if let Some(name) = message["automationRun"]["automation"]["name"].as_str() {
                (name.to_owned(), 0)
            } else if let Some(prev) = previews_by_id.get(id) {
                (
                    prev["text"].as_str().unwrap_or("").to_owned(),
                    prev["imageCount"].as_u64().unwrap_or(0),
                )
            } else {
                continue;
            };
        let turn_key = turn_keys[index].as_deref();
        let reply = turn_key.and_then(|tk| replies_by_turn.get(tk).map(String::as_str));
        let mut obj = Map::new();
        obj.insert("itemId".to_owned(), json!(id));
        obj.insert("sequence".to_owned(), json!(sequence));
        obj.insert("preview".to_owned(), json!(preview_text));
        obj.insert("imageCount".to_owned(), json!(image_count));
        if let Some(tk) = turn_key {
            obj.insert("turnKey".to_owned(), json!(tk));
        }
        if let Some(r) = reply {
            obj.insert("reply".to_owned(), json!(r));
        }
        entries.push(Value::Object(obj));
    }
    entries
}

fn context_sequence_for(sequence: i64, boundaries: &[i64]) -> i64 {
    let mut left = 0usize;
    let mut right = boundaries.len();
    while left < right {
        let mid = (left + right) / 2;
        if boundaries[mid] < sequence {
            left = mid + 1;
        } else {
            right = mid;
        }
    }
    if left > 0 {
        boundaries[left - 1]
    } else {
        0
    }
}

fn rejected_shown_in_place(
    submissions: &[Value],
    command_item_ids: &HashSet<String>,
    clear_sequences: &[i64],
) -> HashSet<String> {
    let mut latest: HashMap<String, i64> = HashMap::new();
    let mut later: Vec<Option<i64>> = vec![None; submissions.len()];
    let scope_key = |sub: &Value| {
        let seq = sub["acceptedSequence"].as_i64().unwrap_or(0);
        let fp = sub["payloadFingerprint"].as_str().unwrap_or("");
        json!([context_sequence_for(seq, clear_sequences), fp]).to_string()
    };
    for idx in (0..submissions.len()).rev() {
        let sub = &submissions[idx];
        let key = scope_key(sub);
        later[idx] = latest.get(&key).copied();
        if !dispatch_was_withdrawn(Some(sub)) {
            if let Some(sa) = sub["submittedAt"].as_i64() {
                latest
                    .entry(key)
                    .and_modify(|v| *v = (*v).max(sa))
                    .or_insert(sa);
            }
        }
    }
    let mut resent = HashSet::new();
    for (idx, sub) in submissions.iter().enumerate() {
        if sub["dispatchState"].as_str() != Some("rejected")
            || dispatch_was_withdrawn(Some(sub))
            || sub
                .get("keptAsQueuedMessageId")
                .is_some_and(|v| !v.is_null())
        {
            continue;
        }
        let cid = sub["clientMessageId"].as_str().unwrap_or("");
        let item_id = submission_key(cid);
        if command_item_ids.contains(&item_id) {
            continue;
        }
        let resolved_at = sub["resolvedAt"].as_i64();
        let cutoff = resolved_at.unwrap_or_else(|| sub["submittedAt"].as_i64().unwrap_or(0));
        if resolved_at.is_some() && later[idx].is_some_and(|l| l >= cutoff) {
            resent.insert(item_id);
        }
    }
    resent
}

fn project_structured_messages(
    items: &[Value],
    submissions: &[Value],
    messages_by_id: &HashMap<String, Value>,
) -> Vec<Value> {
    let stopped_before_start: HashMap<String, &Value> = submissions
        .iter()
        .filter(|s| {
            dispatch_was_withdrawn(Some(s)) && s.get("queuedMessageId").is_none_or(Value::is_null)
        })
        .filter_map(|s| {
            s["clientMessageId"]
                .as_str()
                .map(|cid| (submission_key(cid), s))
        })
        .collect();
    let rejected: HashSet<String> = submissions
        .iter()
        .filter(|s| s["dispatchState"].as_str() == Some("rejected"))
        .filter_map(|s| s["clientMessageId"].as_str())
        .map(submission_key)
        .filter(|id| !stopped_before_start.contains_key(id))
        .collect();
    let command_ids: HashSet<String> = items
        .iter()
        .filter(|it| {
            it["body"]["kind"].as_str() == Some("message")
                && it["body"].get("command").is_some_and(|v| !v.is_null())
        })
        .filter_map(|it| it["itemId"].as_str().map(str::to_owned))
        .collect();
    let clear_seqs: Vec<i64> = items
        .iter()
        .filter(|it| is_context_clear(&it["body"]))
        .filter_map(|it| it["sequence"].as_i64())
        .collect();
    let resent = rejected_shown_in_place(submissions, &command_ids, &clear_seqs);
    let _ = resent; // In outline, any rejected/unsent item stays out after `!message.unsent`
    let visible_items: Vec<&Value> = items
        .iter()
        .filter(|it| {
            let id = it["itemId"].as_str().unwrap_or("");
            !rejected.contains(id)
        })
        .collect();
    let subs_by_item: HashMap<String, &Value> = submissions
        .iter()
        .filter_map(|s| {
            s["clientMessageId"]
                .as_str()
                .map(|cid| (submission_key(cid), s))
        })
        .collect();

    let mut delivered = Vec::new();
    for item in visible_items {
        let id = item["itemId"].as_str().unwrap_or("");
        let Some(row) = messages_by_id.get(id) else {
            continue;
        };
        let sub = subs_by_item.get(id).copied();
        if let Some(s) = sub {
            if s.get("queuedMessageId").is_none_or(Value::is_null)
                && s["dispatchState"].as_str() == Some("pending")
                && s["reason"].as_str() == Some("queued")
            {
                continue;
            }
        }
        let mut msg = row.clone();
        if let Some(s) = sub {
            if matches!(s["dispatchState"].as_str(), Some("pending" | "unknown")) {
                msg["deliveryState"] = s["dispatchState"].clone();
                if let Some(qid) = s.get("queuedMessageId").filter(|v| !v.is_null()) {
                    msg["queuedMessageId"] = qid.clone();
                }
            }
        }
        delivered.push(msg);
    }
    collapse_provider_retry_runs(delivered)
}

fn is_provider_retry_row(msg: &Value) -> bool {
    if msg["role"].as_str() != Some("system") {
        return false;
    }
    let Some(blocks) = msg["blocks"].as_array() else {
        return false;
    };
    blocks.len() == 1
        && blocks[0]["type"].as_str() == Some("text")
        && blocks[0]["failure"]["kind"].as_str() == Some("providerRetrying")
}

fn collapse_provider_retry_runs(messages: Vec<Value>) -> Vec<Value> {
    if !messages.iter().any(is_provider_retry_row) {
        return messages;
    }
    let mut open_runs: HashMap<Option<String>, usize> = HashMap::new();
    let mut drawn: Vec<Option<Value>> = Vec::with_capacity(messages.len());
    for msg in messages {
        if msg["role"].as_str() == Some("system")
            && msg["blocks"].as_array().is_some_and(|b| {
                b.iter().any(|bl| {
                    bl["type"].as_str() == Some("text")
                        && bl["contextClear"]["kind"].as_str().is_some()
                })
            })
        {
            open_runs.clear();
        }
        let agent = agent_item_subagent_id(&msg).map(str::to_owned);
        if !is_provider_retry_row(&msg) {
            open_runs.remove(&agent);
            drawn.push(Some(msg));
            continue;
        }
        if let Some(prev) = open_runs.insert(agent, drawn.len()) {
            drawn[prev] = None;
        }
        drawn.push(Some(msg));
    }
    drawn.into_iter().flatten().collect()
}

fn pos_tuple(msg: &Value) -> Option<(i64, i64)> {
    let jp = msg.get("journalPosition").filter(|v| v.is_object())?;
    Some((
        jp["sequence"].as_i64().unwrap_or(0),
        jp["index"].as_i64().unwrap_or(0),
    ))
}

fn cmp_messages(a: &Value, b: &Value) -> std::cmp::Ordering {
    match (pos_tuple(a), pos_tuple(b)) {
        (Some(pa), Some(pb)) => pa.cmp(&pb),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => {
            let at = a["timestamp"].as_f64().unwrap_or(f64::NEG_INFINITY);
            let bt = b["timestamp"].as_f64().unwrap_or(f64::NEG_INFINITY);
            if at != bt {
                return at.partial_cmp(&bt).unwrap_or(std::cmp::Ordering::Equal);
            }
            let aid = a["id"].as_str().unwrap_or("");
            let bid = b["id"].as_str().unwrap_or("");
            aid.cmp(bid)
        }
    }
}

fn project_transcript_messages(mut messages: Vec<Value>) -> Vec<Value> {
    messages.sort_by(cmp_messages);
    let own: Vec<Value> = messages
        .into_iter()
        .filter(|m| agent_item_subagent_id(m).is_none())
        .collect();
    let folded_runs = fold_automation_run_cards(own);
    let folded_sub = fold_subagent_items(folded_runs);
    fold_tool_messages(folded_sub)
}

fn fold_automation_run_cards(messages: Vec<Value>) -> Vec<Value> {
    let has_wait_ended = messages
        .iter()
        .any(|m| m.get("waitEnded").is_some_and(|v| !v.is_null()));
    if !has_wait_ended {
        return messages;
    }
    let runs: Vec<Value> = messages
        .iter()
        .filter_map(|m| {
            m.get("automationRun")
                .filter(|v| !v.is_null())
                .or_else(|| m["automationRunNotStarted"].get("run"))
                .cloned()
        })
        .collect();
    messages
        .into_iter()
        .filter(|m| {
            let Some(card) = m.get("waitEnded").filter(|v| v.is_object()) else {
                return true;
            };
            let card_id = card["automation"]["id"].as_str();
            !runs.iter().any(|r| {
                r["wait"]["kind"].as_str() == card["ending"]["kind"].as_str()
                    && r["automation"]["id"].as_str() == card_id
            })
        })
        .collect()
}

fn fold_subagent_items(messages: Vec<Value>) -> Vec<Value> {
    // Own messages have already stripped subagent_row entries; keep pass-through.
    messages
}

fn is_tool_only_message(msg: &Value) -> bool {
    let Some(blocks) = msg["blocks"].as_array() else {
        return false;
    };
    !blocks.is_empty()
        && blocks
            .iter()
            .all(|b| matches!(b["type"].as_str(), Some("tool-call" | "tool-result")))
}

fn fold_tool_messages(messages: Vec<Value>) -> Vec<Value> {
    let mut output: Vec<Value> = Vec::with_capacity(messages.len());
    let mut mutable_asst: Option<usize> = None;
    for msg in messages {
        if msg["unpairedToolResults"].as_bool() == Some(true) {
            output.push(msg);
            mutable_asst = None;
            continue;
        }
        if is_tool_only_message(&msg) {
            if let Some(idx) = mutable_asst {
                if output[idx]["role"].as_str() == Some("assistant") {
                    if let (Some(target), Some(src)) = (
                        output[idx]["blocks"].as_array_mut(),
                        msg["blocks"].as_array(),
                    ) {
                        target.extend(src.iter().cloned());
                    }
                    continue;
                }
            }
        }
        let is_asst = msg["role"].as_str() == Some("assistant");
        let is_pass = msg["blocks"].as_array().is_some_and(|b| {
            b.iter().any(|bl| {
                matches!(
                    bl["type"].as_str(),
                    Some("subagent-group" | "background-task")
                )
            })
        });
        output.push(msg);
        if is_asst {
            mutable_asst = Some(output.len() - 1);
        } else if !is_pass {
            mutable_asst = None;
        }
    }
    output
}

fn native_chat_row_renders_content(blocks: &Value) -> bool {
    let Some(arr) = blocks.as_array() else {
        return false;
    };
    for b in arr {
        let t = b["type"].as_str().unwrap_or("");
        if t == "text" {
            if b.get("providerFrame").is_some_and(|v| v.is_object())
                && b["text"].as_str().unwrap_or("").is_empty()
            {
                continue;
            }
            if !b["text"].as_str().unwrap_or("").is_empty() {
                return true;
            }
        } else if matches!(
            t,
            "image-ref" | "tool-call" | "tool-result" | "subagent-group" | "background-task"
        ) {
            return true;
        }
    }
    false
}

fn structured_turn_anchors(items: &[Value], submissions: &[Value]) -> HashMap<String, String> {
    let user_ids: HashSet<String> = items
        .iter()
        .filter(|it| {
            it["body"]["kind"].as_str() == Some("message")
                && it["body"]["role"].as_str() == Some("user")
                && it["turnScope"]["kind"].as_str() != Some("unknown")
        })
        .filter_map(|it| it["itemId"].as_str().map(str::to_owned))
        .collect();
    let steered_into: HashMap<String, String> = items
        .iter()
        .filter(|it| {
            it["turnScope"]["kind"].as_str() == Some("turn")
                && it["itemId"]
                    .as_str()
                    .is_some_and(|id| user_ids.contains(id))
        })
        .filter_map(|it| {
            Some((
                it["itemId"].as_str()?.to_owned(),
                it["turnScope"]["turnItemId"].as_str()?.to_owned(),
            ))
        })
        .collect();
    let mut aliases: HashMap<String, String> = HashMap::new();
    for sub in submissions {
        if let (Some(pi), Some(cid)) = (
            sub["providerItemId"].as_str(),
            sub["clientMessageId"].as_str(),
        ) {
            aliases
                .entry(pi.to_owned())
                .or_insert_with(|| submission_key(cid));
        }
    }
    let in_flight: HashSet<String> = submissions
        .iter()
        .filter(|s| {
            s["dispatchState"].as_str() == Some("pending")
                && s.get("providerItemId").is_none_or(Value::is_null)
                && s["reason"].as_str() != Some("queued")
        })
        .filter_map(|s| s["clientMessageId"].as_str().map(submission_key))
        .collect();
    let mut anchors = HashMap::new();
    let mut preceding_user: Option<String> = None;
    let mut in_flight_since_last_turn: Option<String> = None;
    for item in items {
        if item["turnScope"]["kind"].as_str() == Some("unknown") {
            preceding_user = None;
            continue;
        }
        let id = item["itemId"].as_str().unwrap_or("");
        if user_ids.contains(id) {
            preceding_user = Some(id.to_owned());
            if in_flight_since_last_turn.is_none() && in_flight.contains(id) {
                in_flight_since_last_turn = Some(id.to_owned());
            }
            continue;
        }
        let Some(turn) = read_turn(&item["body"]) else {
            continue;
        };
        if !is_root_item(item) {
            continue;
        }
        let anchor = match turn["userItemId"].as_str() {
            None => preceding_user.as_deref().unwrap_or(id).to_owned(),
            Some(key) if user_ids.contains(key) => key.to_owned(),
            Some(key) => {
                if let Some(aliased) = aliases.get(key).filter(|a| user_ids.contains(a.as_str())) {
                    if let Some(ref inf) = in_flight_since_last_turn {
                        if steered_into.get(aliased).map(String::as_str) == Some(id) {
                            inf.clone()
                        } else {
                            aliased.clone()
                        }
                    } else {
                        aliased.clone()
                    }
                } else {
                    in_flight_since_last_turn
                        .as_deref()
                        .unwrap_or(id)
                        .to_owned()
                }
            }
        };
        anchors.insert(id.to_owned(), anchor);
        in_flight_since_last_turn = None;
    }
    anchors
}

fn compute_turn_keys(
    messages: &[Value],
    items: &[Value],
    submissions: &[Value],
) -> Vec<Option<String>> {
    let anchors = structured_turn_anchors(items, submissions);
    let host_states_scopes = items
        .iter()
        .any(|it| it.get("turnScope").is_some_and(|v| !v.is_null()));
    if !host_states_scopes {
        let mut record_keys: HashMap<String, Option<String>> = HashMap::new();
        for item in items {
            let id = item["itemId"].as_str().unwrap_or("");
            if read_turn(&item["body"]).is_some() && is_root_item(item) {
                record_keys.insert(id.to_owned(), anchors.get(id).cloned());
            }
        }
        let openers: HashSet<String> = record_keys.values().flatten().cloned().collect();
        let mut journal_keys: HashMap<String, String> = HashMap::new();
        let mut current_key: Option<String> = None;
        let mut pending_users: Vec<String> = Vec::new();
        for item in items {
            let id = item["itemId"].as_str().unwrap_or("");
            if let Some(rk) = record_keys.get(id) {
                current_key = rk.clone();
                pending_users.clear();
                continue;
            }
            if read_turn(&item["body"]).is_some() {
                continue;
            }
            if item["body"]["kind"].as_str() == Some("message")
                && item["body"]["role"].as_str() == Some("user")
            {
                if openers.contains(id) {
                    journal_keys.insert(id.to_owned(), id.to_owned());
                } else if current_key.is_some() {
                    pending_users.push(id.to_owned());
                }
                continue;
            }
            if let Some(ref ck) = current_key {
                for uid in pending_users.drain(..) {
                    journal_keys.insert(uid, ck.clone());
                }
                journal_keys.insert(id.to_owned(), ck.clone());
            }
        }
        let mut current_tk: Option<String> = None;
        return messages
            .iter()
            .map(|msg| {
                let id = msg["id"].as_str().unwrap_or("");
                if let Some(owned) = journal_keys.get(id) {
                    current_tk = Some(owned.clone());
                    return current_tk.clone();
                }
                if msg["role"].as_str() == Some("user") {
                    current_tk = Some(id.to_owned());
                }
                current_tk.clone()
            })
            .collect();
    }

    let anchoring: HashSet<&str> = anchors.values().map(String::as_str).collect();
    let scopes: HashMap<&str, &Value> = items
        .iter()
        .filter_map(|it| Some((it["itemId"].as_str()?, it.get("turnScope")?)))
        .collect();
    messages
        .iter()
        .map(|msg| {
            let id = msg["id"].as_str().unwrap_or("");
            if msg["unsent"].as_bool() == Some(true) {
                return None;
            }
            let scope = scopes.get(id).copied();
            if scope.is_some_and(|s| s["kind"].as_str() == Some("unknown")) {
                return None;
            }
            let turn_key = scope
                .filter(|s| s["kind"].as_str() == Some("turn"))
                .and_then(|s| s["turnItemId"].as_str())
                .and_then(|tid| anchors.get(tid))
                .cloned();
            if msg["role"].as_str() == Some("user") {
                if anchoring.contains(id) {
                    Some(id.to_owned())
                } else {
                    Some(turn_key.unwrap_or_else(|| id.to_owned()))
                }
            } else {
                turn_key
            }
        })
        .collect()
}

fn truncate_preview(text: &str, max_chars: usize) -> String {
    if text.encode_utf16().count() <= max_chars {
        return text.to_owned();
    }
    slice_utf16(text, max_chars).trim_end().to_owned()
}

fn with_preview_cap(entries: &[Value], max_chars: usize) -> Vec<Value> {
    entries
        .iter()
        .map(|entry| {
            let orig = entry["preview"].as_str().unwrap_or("");
            let capped = truncate_preview(orig, max_chars);
            if capped == orig {
                entry.clone()
            } else {
                let mut c = entry.clone();
                c["preview"] = json!(capped);
                c
            }
        })
        .collect()
}

fn entry_bytes(entry: &Value) -> usize {
    json_bytes(entry) + 1
}

fn total_bytes(entries: &[Value]) -> usize {
    entries.iter().map(entry_bytes).sum()
}

fn bound_outline(session: &str, cursor: &Value, projected: &[Value], budget_bytes: usize) -> Value {
    let mut entries = with_preview_cap(projected, AGENT_SESSION_OUTLINE_PREVIEW_MAX_CHARS);
    if total_bytes(&entries) > budget_bytes {
        for e in &mut entries {
            if let Some(obj) = e.as_object_mut() {
                obj.remove("reply");
            }
        }
    }
    for cap in [DEGRADED_PREVIEW_MAX_CHARS, 0] {
        if total_bytes(&entries) <= budget_bytes {
            break;
        }
        entries = with_preview_cap(&entries, cap);
    }
    let mut total = total_bytes(&entries);
    let mut first = 0usize;
    while total > budget_bytes && first < entries.len() {
        total -= entry_bytes(&entries[first]);
        first += 1;
    }
    let final_entries = if first == 0 {
        entries
    } else {
        entries[first..].to_vec()
    };
    json!({
        "sessionId": session,
        "humanMessagesOnly": true,
        "cursor": cursor,
        "entries": final_entries,
        "omittedEntries": first,
    })
}
