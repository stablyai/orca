use crate::database_read::req_str;
use crate::ipc::ReadError;
use crate::journal_item::{
    agent_journal_item_for_wire, bound_journal_key_component, bounded_stored_json_from_row,
    bounded_stored_json_sql, context_epoch, decompress_wire_blob, display_turn_state,
    has_stored_output, hydrate_item_output, hydrate_item_owner, hydrate_message_body_owner_val,
    hydrate_text_tail, hydrated_item_owner_wire_bytes, json_bytes, read_journal_domain_stop_states,
    resolve_journal_domain_display, shortened_agent_journal_item, submission_key,
    AGENT_SESSION_ITEM_WIRE_VERSION, HISTORY_PAGE_CONTENT_BUDGET_BYTES,
    JOURNAL_COMPRESSED_WIRE_VERSION,
};
use crate::journal_rules::{
    agent_item_subagent_id, is_context_clear, is_root_item, parse_json_str, read_turn,
};
use crate::point_status_ctx::read_work_for_history;
use rusqlite::{params, types::ValueRef, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

const INITIAL_HISTORY_LIMIT: usize = 75;
const DEFAULT_HISTORY_LIMIT: usize = 40;
const MAX_HISTORY_LIMIT: usize = 200;
const INITIAL_HISTORY_PAGE_CONTENT_BUDGET_BYTES: usize = 1024 * 1024;
const MOBILE_BRIDGE_MAX_FRAME_BYTES: usize = 640 * 1024;
const FRAME_METADATA_CEILING_BYTES: usize = 64 * 1024;
const BOUNDED_FRAME_CONTENT_BUDGET_BYTES: usize =
    MOBILE_BRIDGE_MAX_FRAME_BYTES - FRAME_METADATA_CEILING_BYTES;
const BOUNDED_FRAME_ROW_BYTES: usize = BOUNDED_FRAME_CONTENT_BUDGET_BYTES / 8;
const MAX_JOURNAL_LIFECYCLE_BATCH_MUTATIONS: usize = 200;
const MAX_SAFE_INT: i64 = 9_007_199_254_740_991;
const ROSTER_MAX_ENTRIES: usize = 64;
const ROSTER_MAX_BYTES: usize = 16 * 1024;
const HISTORY_TOO_LARGE_TEXT: &str = "This part of the chat was too large to show.";

#[derive(Clone)]
struct Head {
    session_id: String,
    epoch: String,
    ctx_epoch: String,
    sequence: i64,
    retained_sequence: i64,
}

#[derive(Clone)]
struct Cursor {
    epoch: String,
    sequence: i64,
}

#[derive(Clone)]
struct QueuedImagesPolicy {
    ids: Vec<(String, bool)>,
    image_ids: HashSet<String>,
    active_source_ids: Vec<String>,
    links: HashMap<String, Vec<String>>,
    transforms_submissions: bool,
}

#[derive(Clone)]
struct ReaderConfig {
    bounded: bool,
    budget_bytes: usize,
    queued_images: Option<QueuedImagesPolicy>,
}

#[derive(Clone)]
struct ItemForm {
    item: Value,
    bytes: usize,
}

#[derive(Clone)]
struct SourcePlacementInfo {
    id: String,
    placement: Value,
    attempt_sequence: Option<i64>,
    attempt_index: Option<i64>,
}

#[derive(Clone)]
struct HistoryHeader {
    item_id: String,
    sequence: i64,
    sequence_index: i64,
    ordinal: i64,
    own: bool,
    subagent_group_key: Option<String>,
    bytes: Option<usize>,
    submission_bytes: usize,
    source: Option<SourcePlacementInfo>,
}

pub fn read_domain_history_frame(
    conn: &Connection,
    request: &Value,
    work: Option<&Value>,
) -> Result<Value, ReadError> {
    let tx = conn.unchecked_transaction()?;
    let session_id = req_str(request, "sessionId")?;
    let head = read_head(&tx, session_id)?;
    let reader = parse_reader_config(request);
    let result = read_history(&tx, &head, request, &reader)?;
    let answered = match work.filter(|w| !w.is_null()) {
        Some(work_obj) if !work_matches_head(work_obj, &head) => Some(read_work_for_history(
            &tx,
            &head.session_id,
            &head.epoch,
            &work_obj["read"],
        )?),
        _ => None,
    };
    let accepted_unopened = if request["acceptedUnopened"].as_bool() == Some(true) {
        let after_seq = latest_turn_item(&tx, &head)?
            .and_then(|it| it["sequence"].as_i64())
            .unwrap_or(-1);
        Some(read_accepted_send_unopened_after(&tx, &head, after_seq)?)
    } else {
        None
    };
    tx.commit()?;
    let mut out = Map::new();
    out.insert("result".to_owned(), result);
    if let Some(w) = answered {
        out.insert("work".to_owned(), w);
    }
    if let Some(u) = accepted_unopened {
        out.insert("acceptedUnopened".to_owned(), Value::Bool(u));
    }
    Ok(Value::Object(out))
}

fn work_matches_head(work: &Value, head: &Head) -> bool {
    let unless_at = &work["unlessAt"];
    if unless_at.is_null() || !unless_at.is_object() {
        return false;
    }
    same_cursor(&unless_at["cursor"], &head.ctx_epoch, head.sequence)
        && same_cursor(&unless_at["physicalCursor"], &head.epoch, head.sequence)
}

fn same_cursor(val: &Value, epoch: &str, sequence: i64) -> bool {
    val["epoch"].as_str() == Some(epoch) && val["sequence"].as_i64() == Some(sequence)
}

fn read_head(conn: &Connection, session_id: &str) -> Result<Head, ReadError> {
    let row = conn
        .prepare_cached(
            "SELECT epoch, last_sequence, retained_sequence, context_boundary FROM journal_chat_state
             WHERE session_id=? AND epoch IS NOT NULL",
        )?
        .query_row(
            [session_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| {
            ReadError::Message("journal history targets a chat without domain state".to_owned())
        })?;
    let (epoch, sequence, retained_sequence, boundary) = row;
    Ok(Head {
        session_id: session_id.to_owned(),
        ctx_epoch: context_epoch(&epoch, boundary),
        epoch,
        sequence,
        retained_sequence,
    })
}

fn parse_reader_config(request: &Value) -> ReaderConfig {
    let reader = &request["reader"];
    let bounded = reader["form"].as_str() == Some("bounded");
    let default_budget = if bounded {
        BOUNDED_FRAME_CONTENT_BUDGET_BYTES
    } else {
        HISTORY_PAGE_CONTENT_BUDGET_BYTES
    };
    let budget_bytes = reader["budgetBytes"]
        .as_u64()
        .map(|b| b as usize)
        .unwrap_or(default_budget);
    let qi = &reader["queuedImages"];
    let queued_images = if qi.is_object() {
        let mut ids = Vec::new();
        let mut active_source_ids = Vec::new();
        if let Some(arr) = qi["ids"].as_array() {
            for entry in arr {
                if let (Some(id), Some(active)) = (entry[0].as_str(), entry[1].as_bool()) {
                    ids.push((id.to_owned(), active));
                    if active {
                        active_source_ids.push(id.to_owned());
                    }
                }
            }
        }
        let mut image_ids = HashSet::new();
        if let Some(arr) = qi["imageIds"].as_array() {
            for entry in arr {
                if let Some(id) = entry.as_str() {
                    image_ids.insert(id.to_owned());
                }
            }
        }
        let mut links = HashMap::new();
        if let Some(arr) = qi["links"].as_array() {
            for entry in arr {
                if let (Some(k), Some(list)) = (entry[0].as_str(), entry[1].as_array()) {
                    let vals = list
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect();
                    links.insert(k.to_owned(), vals);
                }
            }
        }
        let transforms_submissions = !ids.is_empty() || !image_ids.is_empty();
        Some(QueuedImagesPolicy {
            ids,
            image_ids,
            active_source_ids,
            links,
            transforms_submissions,
        })
    } else {
        None
    };
    ReaderConfig {
        bounded,
        budget_bytes,
        queued_images,
    }
}

impl ReaderConfig {
    fn form_item(&self, item: Value) -> ItemForm {
        let client = agent_journal_item_for_wire(&item);
        if self.bounded {
            bounded_frame_item(client.0, client.1)
        } else {
            ItemForm {
                item: client.0,
                bytes: client.1,
            }
        }
    }

    fn use_stored_client_forms(&self) -> bool {
        !self.bounded
            && self
                .queued_images
                .as_ref()
                .is_none_or(|q| !q.transforms_submissions)
    }

    fn source_ids(&self) -> &[String] {
        self.queued_images
            .as_ref()
            .map_or(&[], |q| q.active_source_ids.as_slice())
    }

    fn present_submission(&self, send: Value) -> Value {
        let Some(policy) = &self.queued_images else {
            return send;
        };
        if !policy.transforms_submissions {
            return send;
        }
        let cid = send["clientMessageId"].as_str().unwrap_or("");
        let qid = send["queuedMessageId"].as_str().unwrap_or("");
        let found_active = policy.ids.iter().find(|(id, _)| id == cid).map(|(_, a)| *a);
        if found_active.is_none() && !policy.image_ids.contains(qid) {
            return send;
        }
        let active = found_active == Some(true);
        let mut obj = send.as_object().cloned().unwrap_or_default();
        let queue_val = obj.remove("queuedMessageId");
        let kept_val = obj.remove("keptAsQueuedMessageId");
        if !active {
            let kept = kept_val.or(queue_val);
            if let Some(k) = kept.filter(|v| !v.is_null() && v.as_str() != Some("")) {
                obj.insert("keptAsQueuedMessageId".to_owned(), k);
            }
        }
        if active && obj.get("dispatchState").and_then(Value::as_str) == Some("rejected") {
            obj.insert("resolvedAt".to_owned(), Value::Null);
        }
        Value::Object(obj)
    }
}

fn bounded_frame_item(item: Value, wire_bytes: usize) -> ItemForm {
    match shortened_agent_journal_item(&item, BOUNDED_FRAME_ROW_BYTES, Some(wire_bytes)) {
        Some(fitted) if fitted == item => ItemForm {
            item,
            bytes: wire_bytes,
        },
        Some(fitted) => {
            let bytes = json_bytes(&fitted);
            ItemForm {
                item: fitted,
                bytes,
            }
        }
        None => {
            let marker = oversized_frame_item(&item);
            let bytes = json_bytes(&marker);
            ItemForm {
                item: marker,
                bytes,
            }
        }
    }
}

fn oversized_history_item(item: &Value) -> Value {
    let mut obj = item.as_object().cloned().unwrap_or_default();
    if let Some(id) = item["itemId"].as_str() {
        obj.insert("itemId".to_owned(), json!(bound_journal_key_component(id)));
    }
    obj.insert(
        "body".to_owned(),
        json!({
            "kind": "status",
            "text": HISTORY_TOO_LARGE_TEXT,
            "presentation": "history-item-too-large"
        }),
    );
    Value::Object(obj)
}

fn oversized_frame_item(item: &Value) -> Value {
    let mut marker = oversized_history_item(item);
    if let Some(obj) = marker.as_object_mut() {
        obj.remove("providerParentRef");
        if let Some(aid) = item.get("agentId").and_then(Value::as_str) {
            obj.insert(
                "agentId".to_owned(),
                json!(bound_journal_key_component(aid)),
            );
        }
        if let Some(paid) = item.get("parentAgentId").and_then(Value::as_str) {
            obj.insert(
                "parentAgentId".to_owned(),
                json!(bound_journal_key_component(paid)),
            );
        }
        if item["turnScope"]["kind"].as_str() == Some("turn") {
            if let Some(tid) = item["turnScope"]["turnItemId"].as_str() {
                obj.insert(
                    "turnScope".to_owned(),
                    json!({ "kind": "turn", "turnItemId": bound_journal_key_component(tid) }),
                );
            }
        }
    }
    marker
}

fn resolve_history_limit(val: &Value) -> usize {
    match val.as_f64() {
        Some(f) if f.is_finite() => {
            let clamped = (f.floor() as i64).clamp(1, MAX_HISTORY_LIMIT as i64);
            clamped as usize
        }
        _ => DEFAULT_HISTORY_LIMIT,
    }
}

fn parse_cursor(val: &Value) -> Option<Cursor> {
    let epoch = val["epoch"].as_str()?;
    let seq = val["sequence"].as_f64()?.round() as i64;
    Some(Cursor {
        epoch: epoch.to_owned(),
        sequence: seq,
    })
}

fn read_history(
    conn: &Connection,
    head: &Head,
    request: &Value,
    reader: &ReaderConfig,
) -> Result<Value, ReadError> {
    let direction = request["direction"].as_str().unwrap_or("");
    if direction == "after" {
        return read_forward_history(conn, head, request, reader);
    }
    let cursor = if direction == "before" {
        parse_cursor(&request["cursor"])
    } else {
        None
    };
    if let Some(c) = &cursor {
        if c.epoch != head.ctx_epoch {
            return reset_history(conn, head, request, reader, "epoch_changed");
        }
        if c.sequence > head.sequence {
            return reset_history(conn, head, request, reader, "cursor_ahead");
        }
    }
    let from_sequence = request["fromSequence"].as_i64();
    let own_agent = request["scope"].as_str() == Some("own-agent");
    let fence = request.get("fence").and_then(Value::as_i64);
    let limit = if direction == "hydrate" {
        INITIAL_HISTORY_LIMIT
    } else {
        resolve_history_limit(&request["limit"])
    };
    let page = history_page(
        conn,
        head,
        direction,
        cursor.as_ref(),
        from_sequence,
        own_agent,
        limit,
        fence,
        reader,
    )?;
    let mut result = json!({ "ok": true });
    result["page"] = page;
    Ok(result)
}

fn reset_history(
    conn: &Connection,
    head: &Head,
    request: &Value,
    reader: &ReaderConfig,
    reason: &str,
) -> Result<Value, ReadError> {
    let limit = resolve_history_limit(&request["limit"]);
    let _ = limit;
    let page = history_page(
        conn,
        head,
        "hydrate",
        None,
        None,
        false,
        INITIAL_HISTORY_LIMIT,
        None,
        reader,
    )?;
    let mut result = json!({ "ok": false, "reset": reason });
    result["page"] = page;
    Ok(result)
}

#[allow(clippy::too_many_arguments)]
fn history_page(
    conn: &Connection,
    head: &Head,
    direction: &str,
    cursor: Option<&Cursor>,
    from_sequence: Option<i64>,
    own_agent: bool,
    limit: usize,
    fence: Option<i64>,
    reader: &ReaderConfig,
) -> Result<Value, ReadError> {
    let end = cursor.map_or(MAX_SAFE_INT, |c| c.sequence);
    let from = cursor.and(from_sequence);
    let where_sql = if own_agent {
        "session_id=? AND epoch=? AND hidden=0 AND root=1"
    } else {
        "session_id=? AND epoch=? AND hidden=0"
    };
    let source_ids = reader.source_ids();
    let mut sources = read_source_headers(
        conn,
        head,
        source_ids,
        Some(end),
        from,
        Some(2 * limit),
        own_agent,
    )?;
    if sources.len() == 2 * limit {
        let boundary = sources.last().map(|s| s.sequence).unwrap_or(0);
        let mut next: Vec<HistoryHeader> = sources
            .into_iter()
            .filter(|s| s.sequence > boundary)
            .collect();
        next.extend(read_source_headers(
            conn,
            head,
            source_ids,
            Some(boundary + 1),
            Some(boundary),
            None,
            own_agent,
        )?);
        sources = next;
    }
    let window = select_history_window(
        conn,
        head,
        where_sql,
        end,
        limit,
        &sources,
        from.unwrap_or(-MAX_SAFE_INT),
    )?;
    let tail_budget = direction == "hydrate"
        || (direction == "tail" && !own_agent && limit <= INITIAL_HISTORY_LIMIT);
    let (groups, submissions) = materialize_history_groups(
        conn,
        head,
        &window,
        reader,
        tail_budget,
        reader.queued_images.is_some(),
    )?;
    let items: Vec<Value> = groups.into_iter().rev().flatten().collect();
    let oldest = items
        .first()
        .and_then(|i| i["sequence"].as_i64())
        .unwrap_or(end);
    let has_older_db: bool = conn.query_row(
        &format!(
            "SELECT EXISTS(SELECT 1 FROM journal_items WHERE {where_sql} AND sequence<? LIMIT 1)"
        ),
        params![head.session_id, head.epoch, oldest],
        |r| r.get(0),
    )?;
    let has_older = has_older_db
        || !read_source_headers(
            conn,
            head,
            source_ids,
            Some(oldest),
            None,
            Some(1),
            own_agent,
        )?
        .is_empty();
    let has_newer = if cursor.is_some() {
        let has_newer_db: bool = conn.query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM journal_items WHERE {where_sql} AND sequence>=? LIMIT 1)"),
            params![head.session_id, head.epoch, end],
            |r| r.get(0),
        )?;
        has_newer_db
            || !read_source_headers(conn, head, source_ids, None, Some(end), Some(1), own_agent)?
                .is_empty()
    } else {
        false
    };
    let fallback_cursor = cursor.cloned().unwrap_or(Cursor {
        epoch: head.ctx_epoch.clone(),
        sequence: 0,
    });
    let next_cursor = items.first().and_then(|i| {
        i["sequence"].as_i64().map(|seq| Cursor {
            epoch: head.ctx_epoch.clone(),
            sequence: seq,
        })
    });
    let roster = read_history_roster(conn, head, &items)?;
    let latest_turn_item = latest_turn_item(conn, head)?;
    let out_dir = if direction == "hydrate" {
        "tail"
    } else {
        direction
    };
    Ok(build_history_page(
        head,
        latest_turn_item.as_ref(),
        &submissions,
        out_dir,
        items,
        Vec::new(),
        has_older,
        has_newer,
        &fallback_cursor,
        next_cursor.as_ref(),
        fence,
        roster,
    ))
}

#[allow(clippy::too_many_arguments)]
fn build_history_page(
    head: &Head,
    latest_turn_item: Option<&Value>,
    submissions: &[Value],
    direction: &str,
    items: Vec<Value>,
    removed_item_ids: Vec<String>,
    has_older: bool,
    has_newer: bool,
    fallback_cursor: &Cursor,
    next_cursor: Option<&Cursor>,
    fence: Option<i64>,
    subagent_roster: Option<Vec<Value>>,
) -> Value {
    let page_item_ids: HashSet<&str> = items.iter().filter_map(|i| i["itemId"].as_str()).collect();
    let filtered_submissions: Vec<Value> = submissions
        .iter()
        .filter(|s| {
            s["clientMessageId"]
                .as_str()
                .is_some_and(|cid| page_item_ids.contains(submission_key(cid).as_str()))
        })
        .cloned()
        .collect();
    let oldest = items
        .first()
        .and_then(|i| i["sequence"].as_i64())
        .map(|sequence| json!({ "epoch": head.ctx_epoch, "sequence": sequence }));
    let newest = items
        .last()
        .and_then(|i| i["sequence"].as_i64())
        .map(|sequence| json!({ "epoch": head.ctx_epoch, "sequence": sequence }));
    let next = next_cursor.unwrap_or(fallback_cursor);
    let latest_turn = latest_turn_item.and_then(extract_latest_turn);

    let mut page = Map::new();
    page.insert("sessionId".to_owned(), json!(head.session_id));
    page.insert("epoch".to_owned(), json!(head.ctx_epoch));
    if let Some(f) = fence {
        page.insert("fence".to_owned(), json!(f));
    }
    page.insert("direction".to_owned(), json!(direction));
    page.insert("items".to_owned(), Value::Array(items));
    page.insert("removedItemIds".to_owned(), json!(removed_item_ids));
    page.insert("submissions".to_owned(), Value::Array(filtered_submissions));
    page.insert(
        "window".to_owned(),
        json!({
            "oldest": oldest,
            "newest": newest,
            "nextCursor": { "epoch": next.epoch, "sequence": next.sequence },
        }),
    );
    page.insert(
        "liveCursor".to_owned(),
        json!({ "epoch": head.ctx_epoch, "sequence": head.sequence }),
    );
    page.insert("hasOlder".to_owned(), json!(has_older));
    page.insert("hasNewer".to_owned(), json!(has_newer));
    if let Some(roster) = subagent_roster {
        page.insert("subagentRoster".to_owned(), Value::Array(roster));
    }
    page.insert("latestTurn".to_owned(), latest_turn.unwrap_or(Value::Null));
    Value::Object(page)
}

fn extract_latest_turn(item: &Value) -> Option<Value> {
    let body = &item["body"];
    if is_context_clear(body) {
        return None;
    }
    let turn = read_turn(body)?;
    let mut turn_obj = turn.as_object()?.clone();
    if body["kind"].as_str() == Some("turn") {
        turn_obj.remove("kind");
    }
    Some(json!({
        "itemId": item["itemId"],
        "observedAt": item["observedAt"],
        "turn": Value::Object(turn_obj),
    }))
}

fn read_source_headers(
    conn: &Connection,
    head: &Head,
    ids: &[String],
    before: Option<i64>,
    from: Option<i64>,
    limit: Option<usize>,
    own: bool,
) -> Result<Vec<HistoryHeader>, ReadError> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let wanted: Vec<Value> = ids
        .iter()
        .map(|id| json!({ "id": id, "itemId": submission_key(id) }))
        .collect();
    let wanted_json = serde_json::to_string(&wanted).unwrap_or_else(|_| "[]".to_owned());
    let sql = "SELECT json_extract(wanted.value,'$.id') AS id,
      json_extract(wanted.value,'$.itemId') AS item_id, wanted.key AS source_order,
      CASE WHEN json_extract(owner.facts_json,'$.admission.sourcePlacement') IS NOT NULL
        THEN COALESCE(json_extract(owner.facts_json,'$.handover.sequence'),
          json_extract(owner.facts_json,'$.admission.sourcePlacement.sequence'))
        ELSE COALESCE((CASE WHEN json_valid(card.payload_json) THEN json_extract(card.payload_json,'$.queuedAt.sequence') END),0) END AS source_sequence,
      CASE WHEN json_extract(owner.facts_json,'$.handover') IS NOT NULL THEN 0
        ELSE COALESCE(json_extract(owner.facts_json,'$.admission.sourcePlacement.sequenceIndex'),0)
        END AS source_index,
      owner.attempt_sequence,owner.attempt_index,owner.facts_json,
      octet_length(owner.admission_body_json) AS body_bytes,
      CASE WHEN json_extract(owner.facts_json,'$.admission.sourcePlacement') IS NULL
        THEN (CASE WHEN json_valid(card.payload_json) THEN json_extract(card.payload_json,'$.queuedAt.sequence') END) END AS queued_sequence,
      CASE WHEN json_extract(owner.facts_json,'$.admission.sourcePlacement') IS NULL
        THEN (CASE WHEN json_valid(card.payload_json) THEN octet_length(json_extract(card.payload_json,'$.body')) END) END AS card_body_bytes,
      COALESCE(octet_length(current.payload_json),0) AS submission_bytes
      FROM json_each(?3) wanted
      LEFT JOIN journal_submission_attempts owner ON owner.rowid=(
        SELECT rowid FROM journal_submission_attempts
        WHERE session_id=?1 AND epoch=?2 AND message_id=json_extract(wanted.value,'$.id')
        ORDER BY attempt_sequence DESC,attempt_index DESC LIMIT 1)
      LEFT JOIN journal_submission_attempts current ON current.session_id=?1 AND current.epoch=?2
        AND current.message_id=json_extract(wanted.value,'$.id') AND current.current=1
      LEFT JOIN journal_queue_cards card INDEXED BY journal_queue_source_metadata
        ON card.session_id=?1 AND card.epoch=?2
        AND card.message_id=json_extract(wanted.value,'$.id')
      WHERE COALESCE(current.dispatch_state,'')<>'accepted' AND NOT EXISTS(
        SELECT 1 FROM journal_items WHERE session_id=?1 AND epoch=?2
        AND item_id=json_extract(wanted.value,'$.itemId') AND hidden=0)
      AND (json_extract(owner.facts_json,'$.admission.sourcePlacement') IS NOT NULL
        OR card.message_id IS NOT NULL)
      AND source_sequence<?4 AND source_sequence>=?5
      AND (?7=0 OR json_extract(owner.facts_json,'$.admission.sourcePlacement.agentId') IS NULL)
      ORDER BY source_sequence DESC,source_index DESC,CAST(wanted.key AS INTEGER) DESC LIMIT ?6";
    let mut stmt = conn.prepare_cached(sql)?;
    let mut rows = stmt.query(params![
        head.session_id,
        head.epoch,
        wanted_json,
        before.unwrap_or(MAX_SAFE_INT),
        from.unwrap_or(-MAX_SAFE_INT),
        limit.unwrap_or(ids.len()) as i64,
        i64::from(own),
    ])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let id = r.get::<_, String>(0)?;
        let item_id = r.get::<_, String>(1)?;
        let source_order: i64 = match r.get_ref(2)? {
            ValueRef::Integer(i) => i,
            ValueRef::Text(b) => std::str::from_utf8(b)
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(0),
            _ => 0,
        };
        let attempt_seq = r.get::<_, Option<i64>>(5)?;
        let attempt_idx = r.get::<_, Option<i64>>(6)?;
        let facts_raw = r.get::<_, Option<String>>(7)?;
        let body_bytes = r.get::<_, Option<i64>>(8)?.unwrap_or(0).max(0) as usize;
        let queued_seq = r.get::<_, Option<i64>>(9)?;
        let card_body_bytes = r.get::<_, Option<i64>>(10)?.unwrap_or(0).max(0) as usize;
        let submission_bytes = r.get::<_, Option<i64>>(11)?.unwrap_or(0).max(0) as usize;

        let facts = facts_raw.as_deref().map(parse_json_str).transpose()?;
        let original = facts
            .as_ref()
            .and_then(|f| f.get("admission"))
            .and_then(|a| a.get("sourcePlacement"))
            .filter(|v| !v.is_null());
        let handover = facts
            .as_ref()
            .and_then(|f| f.get("handover"))
            .filter(|v| !v.is_null());
        let placement = match original {
            Some(orig) => build_source_placement(&item_id, orig, handover),
            None => json!({
                "itemId": item_id,
                "revision": 0,
                "sequence": queued_seq.unwrap_or(0),
                "observedAt": 0,
                "turnScope": { "kind": "thread" },
            }),
        };
        let seq = placement["sequence"].as_i64().unwrap_or(0);
        let seq_index = placement["sequenceIndex"].as_i64().unwrap_or(0);
        let own_flag = placement.get("agentId").is_none_or(Value::is_null);
        let bytes = json_bytes(&placement)
            + 8
            + if original.is_some() {
                body_bytes
            } else {
                card_body_bytes
            }
            + submission_bytes;
        let placement_id = placement["itemId"].as_str().unwrap_or("").to_owned();
        out.push(HistoryHeader {
            item_id: placement_id,
            sequence: seq,
            sequence_index: seq_index,
            ordinal: MAX_SAFE_INT - (ids.len() as i64) + source_order,
            own: own_flag,
            subagent_group_key: None,
            bytes: Some(bytes),
            submission_bytes: 0,
            source: Some(SourcePlacementInfo {
                id,
                placement,
                attempt_sequence: original.and(attempt_seq),
                attempt_index: original.and(attempt_idx),
            }),
        });
    }
    Ok(out)
}

fn build_source_placement(item_id: &str, original: &Value, handover: Option<&Value>) -> Value {
    let Some(h) = handover else {
        return original.clone();
    };
    let mut map = Map::new();
    map.insert("itemId".to_owned(), json!(item_id));
    map.insert("revision".to_owned(), json!(0));
    map.insert("sequence".to_owned(), h["sequence"].clone());
    map.insert("observedAt".to_owned(), h["at"].clone());
    map.insert("turnScope".to_owned(), json!({ "kind": "thread" }));
    if h["recovered"].as_bool() == Some(true) {
        map.insert("recovered".to_owned(), json!(true));
        map.insert("recoveredAt".to_owned(), h["at"].clone());
    }
    for key in [
        "agentId",
        "parentAgentId",
        "providerParentRef",
        "producerKind",
        "attempt",
    ] {
        if let Some(v) = original.get(key).filter(|v| !v.is_null()) {
            map.insert(key.to_owned(), v.clone());
        }
    }
    Value::Object(map)
}

fn read_source_body(
    conn: &Connection,
    head: &Head,
    source: &SourcePlacementInfo,
) -> Result<Value, ReadError> {
    let (body_raw, owner_json) = if source.attempt_sequence.is_none() {
        conn.query_row(
            "SELECT json_extract(payload_json,'$.body') AS body, item_owner_json
             FROM journal_queue_cards WHERE session_id=? AND epoch=? AND message_id=?",
            params![head.session_id, head.epoch, source.id],
            |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, Option<String>>(1)?,
                ))
            },
        )
        .optional()?
        .unwrap_or((None, None))
    } else {
        let b = conn
            .query_row(
                "SELECT admission_body_json FROM journal_submission_attempts
                 WHERE session_id=? AND epoch=? AND message_id=? AND attempt_sequence=? AND attempt_index=?",
                params![
                    head.session_id,
                    head.epoch,
                    source.id,
                    source.attempt_sequence.unwrap_or(0),
                    source.attempt_index.unwrap_or(0),
                ],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten();
        (b, None)
    };
    let raw = body_raw.filter(|s| !s.is_empty()).ok_or_else(|| {
        ReadError::Message("retained journal source has no owned body".to_owned())
    })?;
    let body = hydrate_message_body_owner_val(parse_json_str(&raw)?, owner_json.as_deref());
    let mut item = source.placement.as_object().cloned().unwrap_or_default();
    item.insert("body".to_owned(), body);
    Ok(Value::Object(item))
}

fn known_wire_size_sql(alias: &str) -> String {
    format!(
        "({alias}.wire_version={AGENT_SESSION_ITEM_WIRE_VERSION} OR ({alias}.wire_version={JOURNAL_COMPRESSED_WIRE_VERSION} AND {alias}.wire_bytes IS NOT NULL))"
    )
}

fn submission_bytes_sql(alias: &str) -> String {
    format!(
        "COALESCE((SELECT octet_length(attempt.payload_json) FROM journal_submission_attempts attempt
          WHERE attempt.session_id={alias}.session_id AND attempt.epoch={alias}.epoch
            AND attempt.item_id={alias}.item_id AND attempt.current=1), 0)"
    )
}

fn item_bytes_sql(alias: &str) -> String {
    let known = known_wire_size_sql(alias);
    let sub = submission_bytes_sql(alias);
    format!(
        "CASE WHEN {known} THEN COALESCE({alias}.wire_bytes, octet_length({alias}.payload_json)) END + {sub}"
    )
}

fn select_history_window(
    conn: &Connection,
    head: &Head,
    where_sql: &str,
    end: i64,
    limit: usize,
    sources: &[HistoryHeader],
    from: i64,
) -> Result<Vec<HistoryHeader>, ReadError> {
    let mut headers = select_history_headers(conn, head, where_sql, from, end, limit)?;
    for s in sources {
        if s.sequence >= from && s.sequence < end {
            headers.push(s.clone());
        }
    }
    headers.sort_by(|a, b| {
        b.sequence
            .cmp(&a.sequence)
            .then_with(|| b.sequence_index.cmp(&a.sequence_index))
            .then_with(|| b.ordinal.cmp(&a.ordinal))
    });
    let cap = 2 * limit;
    if let Some(boundary) = headers
        .get(cap.saturating_sub(1))
        .filter(|_| headers.len() >= cap)
    {
        let b_seq = boundary.sequence;
        headers.retain(|h| h.sequence >= b_seq);
    }
    Ok(history_window(headers, limit))
}

fn select_history_headers(
    conn: &Connection,
    head: &Head,
    where_sql: &str,
    from: i64,
    end: i64,
    limit: usize,
) -> Result<Vec<HistoryHeader>, ReadError> {
    let known = known_wire_size_sql("item");
    let sub = submission_bytes_sql("item");
    let item_bytes = item_bytes_sql("item");
    let columns = format!(
        "item_id, sequence, sequence_index, ordinal, root, subagent_row, subagent_group_key,
         CASE WHEN {known} THEN 0 ELSE {sub} END AS submission_bytes,
         {item_bytes} AS bytes"
    );
    let order = "ORDER BY sequence DESC, sequence_index DESC, ordinal DESC";
    let cap = 2 * limit;
    let map_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<HistoryHeader> {
        let root: i64 = r.get(4)?;
        let subagent_row: i64 = r.get(5)?;
        Ok(HistoryHeader {
            item_id: r.get(0)?,
            sequence: r.get(1)?,
            sequence_index: r.get(2)?,
            ordinal: r.get(3)?,
            own: root == 1 && subagent_row == 0,
            subagent_group_key: r.get(6)?,
            submission_bytes: r.get::<_, i64>(7)?.max(0) as usize,
            bytes: r.get::<_, Option<i64>>(8)?.map(|v| v.max(0) as usize),
            source: None,
        })
    };
    let sql = format!(
        "SELECT {columns} FROM journal_items item WHERE {where_sql} AND sequence>=? AND sequence<? {order} LIMIT ?"
    );
    let mut rows: Vec<HistoryHeader> = conn
        .prepare_cached(&sql)?
        .query_map(
            params![head.session_id, head.epoch, from, end, cap as i64],
            map_row,
        )?
        .collect::<rusqlite::Result<_>>()?;
    if rows.len() == cap {
        let boundary = rows.last().map(|r| r.sequence).unwrap_or(0);
        let first = rows
            .iter()
            .position(|r| r.sequence == boundary)
            .unwrap_or(rows.len());
        let g_sql =
            format!("SELECT {columns} FROM journal_items item WHERE {where_sql} AND sequence=? {order} LIMIT ?");
        let group: Vec<HistoryHeader> = conn
            .prepare_cached(&g_sql)?
            .query_map(
                params![
                    head.session_id,
                    head.epoch,
                    boundary,
                    (MAX_JOURNAL_LIFECYCLE_BATCH_MUTATIONS + 1) as i64
                ],
                map_row,
            )?
            .collect::<rusqlite::Result<_>>()?;
        if group.len() > MAX_JOURNAL_LIFECYCLE_BATCH_MUTATIONS {
            return Err(ReadError::Message(
                "journal history exceeds the writer sequence group bound".to_owned(),
            ));
        }
        rows.splice(first.., group);
    }
    Ok(rows)
}

fn history_window(headers: Vec<HistoryHeader>, limit: usize) -> Vec<HistoryHeader> {
    let mut own = 0usize;
    let mut start: Option<i64> = None;
    for group in sequence_groups(&headers) {
        let count = group.iter().filter(|h| h.own).count();
        if count == 0 {
            continue;
        }
        if own > 0 && own + count > limit {
            let mut first_of: HashMap<&str, i64> = HashMap::new();
            for header in &headers {
                if let Some(key) = header.subagent_group_key.as_deref() {
                    first_of.insert(key, header.sequence);
                }
            }
            let mut whole = start.unwrap_or(0);
            for header in &headers {
                if header.sequence < whole {
                    break;
                }
                if let Some(key) = header.subagent_group_key.as_deref() {
                    if let Some(&first_seq) = first_of.get(key) {
                        whole = whole.min(first_seq);
                    }
                }
            }
            return headers
                .into_iter()
                .filter(|h| h.sequence >= whole)
                .collect();
        }
        own += count;
        start = group.first().map(|h| h.sequence);
    }
    headers
}

fn sequence_groups(headers: &[HistoryHeader]) -> Vec<Vec<HistoryHeader>> {
    let mut out = Vec::new();
    let mut group: Vec<HistoryHeader> = Vec::new();
    for row in headers {
        if !group.is_empty() && row.sequence != group[0].sequence {
            group.reverse();
            out.push(std::mem::take(&mut group));
        }
        group.push(row.clone());
    }
    if !group.is_empty() {
        group.reverse();
        out.push(group);
    }
    out
}

fn materialize_history_groups(
    conn: &Connection,
    head: &Head,
    window: &[HistoryHeader],
    reader: &ReaderConfig,
    tail_budget: bool,
    has_queued_images: bool,
) -> Result<(Vec<Vec<Value>>, Vec<Value>), ReadError> {
    let budget = if tail_budget {
        reader
            .budget_bytes
            .min(INITIAL_HISTORY_PAGE_CONTENT_BUDGET_BYTES)
    } else {
        reader.budget_bytes
    };
    let page_reader = ReaderConfig {
        budget_bytes: budget,
        ..reader.clone()
    };
    let mut forms: HashMap<String, ItemForm> = HashMap::new();
    let (groups, oversized) = if has_queued_images {
        (sequence_groups(window), false)
    } else {
        admit_history_groups(conn, head, window, budget, reader.budget_bytes, &mut forms)?
    };
    if oversized {
        let first_ids: Vec<String> = groups
            .first()
            .map(|g| g.iter().map(|h| h.item_id.clone()).collect())
            .unwrap_or_default();
        let mut placeholders = Vec::with_capacity(first_ids.len());
        for id in &first_ids {
            placeholders.push(oversized_history_item(&read_history_envelope(
                conn, head, id,
            )?));
        }
        let mut ordinals = HashMap::new();
        let subs = item_submissions(conn, head, &first_ids, None, Some(&mut ordinals), None)?;
        return Ok((vec![placeholders], subs));
    }
    form_history_groups(
        conn,
        head,
        &groups,
        &page_reader,
        &mut forms,
        reader.budget_bytes,
    )
}

fn admit_history_groups(
    conn: &Connection,
    head: &Head,
    window: &[HistoryHeader],
    budget_bytes: usize,
    max_item_bytes: usize,
    forms: &mut HashMap<String, ItemForm>,
) -> Result<(Vec<Vec<HistoryHeader>>, bool), ReadError> {
    let mut groups: Vec<Vec<HistoryHeader>> = Vec::new();
    let mut total = 0usize;
    let stale_all: Vec<String> = window
        .iter()
        .filter(|h| h.bytes.is_none())
        .map(|h| h.item_id.clone())
        .collect();
    let states = read_journal_domain_stop_states(conn, &head.session_id, &head.epoch, &stale_all)?;
    for group in sequence_groups(window) {
        let stale: Vec<String> = group
            .iter()
            .filter(|h| h.bytes.is_none())
            .map(|h| h.item_id.clone())
            .collect();
        let mut current = HashMap::new();
        read_client_forms(conn, head, &stale, &mut current, Some(&states))?;
        let bytes: usize = group
            .iter()
            .map(|h| {
                h.bytes.unwrap_or_else(|| {
                    current.get(&h.item_id).map_or(0, |f| f.bytes) + h.submission_bytes
                })
            })
            .sum();
        if !groups.is_empty() && total + bytes > budget_bytes {
            break;
        }
        for (id, form) in current {
            forms.insert(id, form);
        }
        groups.push(group);
        total += bytes;
        if bytes > max_item_bytes {
            return Ok((groups, true));
        }
        if bytes > budget_bytes {
            break;
        }
    }
    Ok((groups, false))
}

fn form_history_groups(
    conn: &Connection,
    head: &Head,
    groups: &[Vec<HistoryHeader>],
    reader: &ReaderConfig,
    forms: &mut HashMap<String, ItemForm>,
    max_item_bytes: usize,
) -> Result<(Vec<Vec<Value>>, Vec<Value>), ReadError> {
    let mut kept: Vec<Vec<Value>> = Vec::new();
    let mut submissions: Vec<Value> = Vec::new();
    let mut ordinals: HashMap<String, i64> = HashMap::new();
    let mut by_item: HashMap<String, Vec<Value>> = HashMap::new();

    let all_ids: Vec<String> = groups
        .iter()
        .flat_map(|g| g.iter().map(|h| h.item_id.clone()))
        .collect();
    let missing_state_ids: Vec<String> = groups
        .iter()
        .flat_map(|g| {
            g.iter()
                .filter(|h| h.bytes.is_none() && !forms.contains_key(&h.item_id))
                .map(|h| h.item_id.clone())
        })
        .collect();
    let states =
        read_journal_domain_stop_states(conn, &head.session_id, &head.epoch, &missing_state_ids)?;

    let batch_bodies = !reader
        .queued_images
        .as_ref()
        .is_some_and(|q| q.transforms_submissions);
    let preloaded_bodies: Option<HashMap<String, Value>> = if batch_bodies {
        let items = read_client_items(conn, head, &all_ids, forms, Some(&states))?;
        let mut map = HashMap::with_capacity(items.len());
        for it in items {
            if let Some(id) = it["itemId"].as_str() {
                map.insert(id.to_owned(), it);
            }
        }
        item_submissions(
            conn,
            head,
            &all_ids,
            None,
            Some(&mut ordinals),
            Some(&mut by_item),
        )?;
        Some(map)
    } else {
        None
    };

    let mut total = 0usize;
    for group in groups {
        let g_ids: Vec<String> = group.iter().map(|h| h.item_id.clone()).collect();
        let sends = if preloaded_bodies.is_some() {
            g_ids
                .iter()
                .flat_map(|id| by_item.get(id).cloned().unwrap_or_default())
                .collect()
        } else {
            item_submissions(conn, head, &g_ids, Some(reader), Some(&mut ordinals), None)?
        };
        let selected_map: Option<HashMap<String, Value>> = if preloaded_bodies.is_some() {
            None
        } else {
            let items = read_client_items(conn, head, &g_ids, forms, Some(&states))?;
            let mut m = HashMap::with_capacity(items.len());
            for it in items {
                if let Some(id) = it["itemId"].as_str() {
                    m.insert(id.to_owned(), it);
                }
            }
            Some(m)
        };
        let mut formed = Vec::with_capacity(group.len());
        for header in group {
            let raw_item = if let Some(source) = &header.source {
                read_source_body(conn, head, source)?
            } else if let Some(ref bodies) = preloaded_bodies {
                bodies
                    .get(&header.item_id)
                    .cloned()
                    .ok_or_else(|| ReadError::Message(format!("missing item {}", header.item_id)))?
            } else {
                selected_map
                    .as_ref()
                    .and_then(|m| m.get(&header.item_id))
                    .cloned()
                    .ok_or_else(|| ReadError::Message(format!("missing item {}", header.item_id)))?
            };
            formed.push(reader.form_item(raw_item));
        }
        let sub_bytes = submission_bytes_by_item_id(&sends);
        let bytes = history_content_bytes(&formed, &[], &sub_bytes);
        if !kept.is_empty() && total + bytes > reader.budget_bytes {
            break;
        }
        kept.push(
            formed
                .into_iter()
                .map(|f| {
                    if bytes > max_item_bytes {
                        oversized_history_item(&f.item)
                    } else {
                        f.item
                    }
                })
                .collect(),
        );
        submissions.extend(sends);
        total += bytes;
        if bytes > reader.budget_bytes {
            break;
        }
    }
    submissions.sort_by(|a, b| {
        let sa = a["submittedAt"].as_i64().unwrap_or(0);
        let sb = b["submittedAt"].as_i64().unwrap_or(0);
        let oa = a["clientMessageId"]
            .as_str()
            .and_then(|id| ordinals.get(id))
            .copied()
            .unwrap_or(0);
        let ob = b["clientMessageId"]
            .as_str()
            .and_then(|id| ordinals.get(id))
            .copied()
            .unwrap_or(0);
        sa.cmp(&sb).then_with(|| oa.cmp(&ob))
    });
    Ok((kept, submissions))
}

fn read_history_envelope(
    conn: &Connection,
    head: &Head,
    item_id: &str,
) -> Result<Value, ReadError> {
    let (env_raw, revision, sequence, seq_index) = conn.query_row(
        "SELECT placement_json, revision, sequence, sequence_index FROM journal_items
         WHERE session_id=? AND epoch=? AND item_id=?",
        params![head.session_id, head.epoch, item_id],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
            ))
        },
    )?;
    let mut obj = parse_json_str(&env_raw)?
        .as_object()
        .cloned()
        .unwrap_or_default();
    obj.insert("revision".to_owned(), json!(revision));
    obj.insert("sequence".to_owned(), json!(sequence));
    obj.insert("sequenceIndex".to_owned(), json!(seq_index));
    Ok(Value::Object(obj))
}

fn read_client_items(
    conn: &Connection,
    head: &Head,
    ids: &[String],
    forms: &mut HashMap<String, ItemForm>,
    states: Option<&HashMap<String, String>>,
) -> Result<Vec<Value>, ReadError> {
    read_client_forms(conn, head, ids, forms, states)?;
    Ok(ids
        .iter()
        .filter_map(|id| forms.get(id).map(|f| f.item.clone()))
        .collect())
}

fn read_client_forms(
    conn: &Connection,
    head: &Head,
    ids: &[String],
    forms: &mut HashMap<String, ItemForm>,
    states: Option<&HashMap<String, String>>,
) -> Result<(), ReadError> {
    let mut seen = HashSet::new();
    let mut wanted = Vec::new();
    for id in ids {
        if !forms.contains_key(id) && seen.insert(id.as_str()) {
            wanted.push(id.as_str());
        }
    }
    if wanted.is_empty() {
        return Ok(());
    }
    let wanted_json = serde_json::to_string(&wanted).unwrap_or_else(|_| "[]".to_owned());
    let current = format!("item.wire_version={AGENT_SESSION_ITEM_WIRE_VERSION}");
    let compressed = format!("item.wire_version={JOURNAL_COMPRESSED_WIRE_VERSION}");
    let has_compressed = format!("({compressed} AND item.wire_blob IS NOT NULL)");
    let client_json_col = bounded_stored_json_sql(
        &format!(
            "CASE WHEN {current} THEN COALESCE(item.wire_json,item.payload_json)
             WHEN {has_compressed} THEN NULL
             ELSE item.payload_json END"
        ),
        "client_json",
        Some(&format!(
            "CASE WHEN {current} THEN COALESCE(octet_length(item.wire_json),octet_length(item.payload_json))
             WHEN {has_compressed} THEN 0
             ELSE octet_length(item.payload_json) END"
        )),
        Some("item.payload_json"),
    );
    let sql = format!(
        "SELECT item.item_id, item.wire_version, {client_json_col},
           CASE WHEN {current} THEN COALESCE(item.wire_bytes,octet_length(item.payload_json))
                WHEN {compressed} THEN item.wire_bytes END AS client_bytes,
           CASE WHEN ({current} AND item.wire_json IS NOT NULL) OR {has_compressed} THEN NULL
                ELSE item.output_blob END AS output_blob,
           CASE WHEN {compressed} THEN item.wire_blob END AS wire_blob,
           item.item_owner_json
         FROM json_each(?) wanted
         CROSS JOIN journal_items item
         WHERE item.session_id=? AND item.epoch=? AND item.item_id=wanted.value AND item.hidden=0"
    );
    let mut computed_states: Option<HashMap<String, String>> = None;
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut rows = stmt.query(params![wanted_json, head.session_id, head.epoch])?;
    while let Some(row) = rows.next()? {
        let item_id: String = row.get(0)?;
        let wire_version: Option<i64> = row.get(1)?;
        let client_bytes: Option<i64> = row.get(4)?;
        let output_blob: Option<Vec<u8>> = row.get(5)?;
        let wire_blob: Option<Vec<u8>> = row.get(6)?;
        let owner_json: Option<String> = row.get(7)?;

        if wire_version != Some(AGENT_SESSION_ITEM_WIRE_VERSION)
            && wire_version != Some(JOURNAL_COMPRESSED_WIRE_VERSION)
            && states.is_none()
            && computed_states.is_none()
        {
            let wanted_owned: Vec<String> = wanted.iter().map(|s| (*s).to_owned()).collect();
            computed_states = Some(read_journal_domain_stop_states(
                conn,
                &head.session_id,
                &head.epoch,
                &wanted_owned,
            )?);
        }
        let active_states = states.or(computed_states.as_ref());

        if wire_version == Some(JOURNAL_COMPRESSED_WIRE_VERSION) {
            if let (Some(wb), Some(cb)) = (wire_blob.as_deref(), client_bytes) {
                if let Some(wire_json) = decompress_wire_blob(wb, cb.max(0) as usize) {
                    let parsed = parse_json_str(&wire_json)?;
                    let owner_extra =
                        hydrated_item_owner_wire_bytes(&parsed, owner_json.as_deref());
                    let item = hydrate_item_owner(parsed, owner_json.as_deref());
                    forms.insert(
                        item_id,
                        ItemForm {
                            item,
                            bytes: cb.max(0) as usize + owner_extra,
                        },
                    );
                    continue;
                }
            }
            let (raw_json, fb_blob) = if matches!(row.get_ref("client_json")?, ValueRef::Null) {
                let payload_col = bounded_stored_json_sql(
                    "payload_json",
                    "payload_json",
                    None,
                    Some("payload_json"),
                );
                let fb_sql = format!(
                    "SELECT {payload_col}, output_blob FROM journal_items
                     WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0"
                );
                let fb = conn
                    .prepare_cached(&fb_sql)?
                    .query_row(params![head.session_id, head.epoch, item_id], |r| {
                        Ok((
                            bounded_stored_json_from_row(r, "payload_json"),
                            r.get::<_, Option<Vec<u8>>>(2)?,
                        ))
                    })
                    .optional()?;
                match fb {
                    Some((res, b)) => (res?, b),
                    None => ("{}".to_owned(), None),
                }
            } else {
                (
                    bounded_stored_json_from_row(row, "client_json")?,
                    output_blob,
                )
            };
            let full = hydrate_selected_item(
                conn,
                head,
                parse_json_str(&raw_json)?,
                fb_blob.as_deref(),
                owner_json.as_deref(),
            )?;
            let (item, bytes) = agent_journal_item_for_wire(&full);
            forms.insert(item_id, ItemForm { item, bytes });
            continue;
        }

        let client_json = bounded_stored_json_from_row(row, "client_json")?;
        let parsed = parse_json_str(&client_json)?;
        let item = hydrate_selected_item(
            conn,
            head,
            parsed,
            output_blob.as_deref(),
            owner_json.as_deref(),
        )?;
        if wire_version == Some(AGENT_SESSION_ITEM_WIRE_VERSION) {
            let owner_extra = hydrated_item_owner_wire_bytes(&item, owner_json.as_deref());
            let bytes = client_bytes.unwrap_or(0).max(0) as usize + owner_extra;
            forms.insert(item_id, ItemForm { item, bytes });
        } else {
            let turn_state = active_states
                .and_then(|s| display_turn_state(&item, s))
                .map(str::to_owned);
            let displayed =
                resolve_journal_domain_display(item, wire_version, None, turn_state.as_deref());
            let (wired, bytes) = agent_journal_item_for_wire(&displayed);
            forms.insert(item_id, ItemForm { item: wired, bytes });
        }
    }
    Ok(())
}

fn hydrate_selected_item(
    conn: &Connection,
    head: &Head,
    item: Value,
    selected_blob: Option<&[u8]>,
    owner_json: Option<&str>,
) -> Result<Value, ReadError> {
    let owned = hydrate_item_owner(item, owner_json);
    if !has_stored_output(&owned) {
        return Ok(hydrate_text_tail(
            conn,
            &head.session_id,
            &head.epoch,
            owned,
        )?);
    }
    Ok(hydrate_item_output(owned, selected_blob))
}

fn item_submissions(
    conn: &Connection,
    head: &Head,
    item_ids: &[String],
    presenter: Option<&ReaderConfig>,
    mut ordinals: Option<&mut HashMap<String, i64>>,
    mut by_item: Option<&mut HashMap<String, Vec<Value>>>,
) -> Result<Vec<Value>, ReadError> {
    if item_ids.is_empty() {
        return Ok(Vec::new());
    }
    let ids_json = serde_json::to_string(item_ids).unwrap_or_else(|_| "[]".to_owned());
    let mut stmt = conn.prepare_cached(
        "SELECT attempt.payload_json, attempt.ordinal, attempt.item_id FROM json_each(?) wanted
         CROSS JOIN journal_submission_attempts attempt
         WHERE attempt.session_id=? AND attempt.epoch=? AND attempt.current=1 AND attempt.item_id=wanted.value
         ORDER BY attempt.submitted_at, attempt.ordinal",
    )?;
    let mut rows = stmt.query(params![ids_json, head.session_id, head.epoch])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let raw: String = r.get(0)?;
        let ordinal: i64 = r.get(1)?;
        let item_id: String = r.get(2)?;
        let mut send = parse_json_str(&raw)?;
        if let Some(p) = presenter {
            send = p.present_submission(send);
        }
        if let Some(ords) = ordinals.as_deref_mut() {
            if let Some(cid) = send["clientMessageId"].as_str() {
                ords.insert(cid.to_owned(), ordinal);
            }
        }
        if let Some(map) = by_item.as_deref_mut() {
            map.entry(item_id).or_default().push(send.clone());
        }
        out.push(send);
    }
    Ok(out)
}

fn submission_bytes_by_item_id(submissions: &[Value]) -> HashMap<String, usize> {
    let mut map = HashMap::with_capacity(submissions.len());
    for s in submissions {
        if let Some(cid) = s["clientMessageId"].as_str() {
            map.insert(submission_key(cid), json_bytes(s));
        }
    }
    map
}

fn history_content_bytes(
    items: &[ItemForm],
    removed_item_ids: &[String],
    submission_bytes: &HashMap<String, usize>,
) -> usize {
    let items_total: usize = items
        .iter()
        .map(|f| {
            let sub = f
                .item
                .get("itemId")
                .and_then(Value::as_str)
                .and_then(|id| submission_bytes.get(id))
                .copied()
                .unwrap_or(0);
            f.bytes + sub
        })
        .sum();
    let removed_total: usize = removed_item_ids
        .iter()
        .map(|id| json_bytes(&json!(id)) + 1)
        .sum();
    items_total + removed_total
}

fn latest_turn_item(conn: &Connection, head: &Head) -> Result<Option<Value>, ReadError> {
    let id = conn
        .prepare_cached(
            "SELECT item_id FROM journal_items item INDEXED BY journal_items_turn_marker
             WHERE session_id=? AND epoch=? AND hidden=0 AND turn_marker=1
             ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1",
        )?
        .query_row(params![head.session_id, head.epoch], |r| {
            r.get::<_, String>(0)
        })
        .optional()?;
    let Some(item_id) = id else {
        return Ok(None);
    };
    let mut forms = HashMap::new();
    let mut items = read_client_items(conn, head, &[item_id], &mut forms, None)?;
    Ok(items.pop())
}

fn read_accepted_send_unopened_after(
    conn: &Connection,
    head: &Head,
    after_sequence: i64,
) -> Result<bool, ReadError> {
    let row = conn
        .prepare_cached(
            "SELECT item.sequence, item.hidden, item.root, item.turn_scope_kind,
               attempt.current, attempt.dispatch_state
             FROM (SELECT session_id,epoch,item_id,current,dispatch_state
               FROM journal_submission_attempts INDEXED BY journal_submission_order
               WHERE session_id=? AND epoch=? AND current=1
               ORDER BY submitted_at DESC, ordinal DESC, message_id DESC LIMIT 1) attempt
             JOIN journal_items item ON item.session_id=attempt.session_id AND item.epoch=attempt.epoch
               AND item.item_id=attempt.item_id",
        )?
        .query_row(params![head.session_id, head.epoch], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, String>(5)?,
            ))
        })
        .optional()?;
    Ok(match row {
        Some((seq, hidden, root, turn_scope_kind, dispatch_state)) => {
            dispatch_state == "accepted"
                && seq > after_sequence
                && hidden == 0
                && root == 1
                && turn_scope_kind.as_deref() != Some("turn")
        }
        None => false,
    })
}

fn read_history_roster(
    conn: &Connection,
    head: &Head,
    page: &[Value],
) -> Result<Option<Vec<Value>>, ReadError> {
    let mut missing: HashSet<String> = page
        .iter()
        .filter_map(|it| agent_item_subagent_id(it).map(str::to_owned))
        .collect();
    for item in page {
        if item.get("agentId").is_none_or(Value::is_null)
            && item["body"]["kind"].as_str() == Some("message")
        {
            for entry in named_subagents_in_body(&item["body"]) {
                if let Some(id) = entry["id"].as_str() {
                    missing.remove(id);
                }
            }
        }
    }
    if missing.is_empty() {
        return Ok(None);
    }
    let mut earliest = conn.prepare_cached(
        "SELECT item_id, sequence, sequence_index, ordinal FROM journal_item_subagent_names
         WHERE session_id=? AND epoch=? AND subagent_id=? AND hidden=0
         ORDER BY sequence, sequence_index, ordinal LIMIT 1",
    )?;
    let mut naming: HashMap<String, (i64, i64, i64)> = HashMap::new();
    for id in &missing {
        if let Some((item_id, seq, seq_idx, ord)) = earliest
            .query_row(params![head.session_id, head.epoch, id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })
            .optional()?
        {
            naming.insert(item_id, (seq, seq_idx, ord));
        }
    }
    let mut ordered: Vec<(String, (i64, i64, i64))> = naming.into_iter().collect();
    ordered.sort_by_key(|(_, a)| *a);
    ordered.truncate(ROSTER_MAX_ENTRIES);
    let mut body_stmt = conn.prepare_cached(
        "SELECT payload_json FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?",
    )?;
    let mut named_items = Vec::with_capacity(ordered.len());
    for (item_id, _) in ordered {
        let raw: String =
            body_stmt.query_row(params![head.session_id, head.epoch, item_id], |r| r.get(0))?;
        let hydrated = hydrate_selected_item(conn, head, parse_json_str(&raw)?, None, None)?;
        named_items.push(hydrated);
    }
    Ok(off_page_subagent_roster(&named_items, page))
}

fn off_page_subagent_roster(journal: &[Value], page: &[Value]) -> Option<Vec<Value>> {
    let mut unnamed: HashSet<String> = HashSet::new();
    for item in page {
        if let Some(id) = agent_item_subagent_id(item) {
            unnamed.insert(id.to_owned());
        }
    }
    for item in page {
        if is_root_item(item) && item["body"]["kind"].as_str() == Some("message") {
            for entry in named_subagents_in_body(&item["body"]) {
                if let Some(id) = entry["id"].as_str() {
                    unnamed.remove(id);
                }
            }
        }
    }
    if unnamed.is_empty() {
        return None;
    }
    let mut named = Vec::new();
    let mut bytes = 0usize;
    for item in journal {
        if !is_root_item(item) || item["body"]["kind"].as_str() != Some("message") {
            continue;
        }
        for entry in named_subagents_in_body(&item["body"]) {
            let Some(id) = entry["id"].as_str() else {
                continue;
            };
            if !unnamed.remove(id) || named.len() >= ROSTER_MAX_ENTRIES {
                continue;
            }
            let mut candidate = Map::new();
            candidate.insert("itemId".to_owned(), item["itemId"].clone());
            candidate.insert("sequence".to_owned(), item["sequence"].clone());
            if let Some(si) = item.get("sequenceIndex").filter(|v| !v.is_null()) {
                candidate.insert("sequenceIndex".to_owned(), si.clone());
            }
            candidate.insert("revision".to_owned(), item["revision"].clone());
            candidate.insert("entry".to_owned(), entry);
            let cand_val = Value::Object(candidate);
            let size = json_bytes(&cand_val);
            if bytes + size <= ROSTER_MAX_BYTES {
                named.push(cand_val);
                bytes += size;
            }
        }
        if unnamed.is_empty() || named.len() >= ROSTER_MAX_ENTRIES {
            break;
        }
    }
    if named.is_empty() {
        None
    } else {
        Some(named)
    }
}

fn named_subagents_in_body(body: &Value) -> Vec<Value> {
    let Some(blocks) = body["blocks"].as_array() else {
        return Vec::new();
    };
    let mut entries = Vec::new();
    for block in blocks {
        match block["type"].as_str() {
            Some("subagent-group") => {
                if let Some(agents) = block["agents"].as_array() {
                    entries.extend(agents.iter().cloned());
                }
            }
            Some("subagent") => {
                let mut entry = Map::new();
                entry.insert("id".to_owned(), block["id"].clone());
                entry.insert("label".to_owned(), block["label"].clone());
                entry.insert("state".to_owned(), block["state"].clone());
                for opt in [
                    "tokens",
                    "startedAt",
                    "settledAt",
                    "earlierRunsMs",
                    "agentType",
                    "model",
                    "effort",
                    "operation",
                    "lastMessage",
                ] {
                    if let Some(v) = block.get(opt).filter(|v| !v.is_null()) {
                        entry.insert(opt.to_owned(), v.clone());
                    }
                }
                entries.push(Value::Object(entry));
            }
            _ => {}
        }
    }
    entries
}

struct EventRow {
    seq: i64,
    item_ids: Vec<String>,
    submission_ids: Vec<String>,
}

enum EventsResult {
    Reset(&'static str),
    Ok { rows: Vec<EventRow>, through: i64 },
}

type ProjectedBatch = (Vec<ItemForm>, Vec<String>, Vec<Value>);

fn read_forward_history(
    conn: &Connection,
    head: &Head,
    request: &Value,
    reader: &ReaderConfig,
) -> Result<Value, ReadError> {
    let Some(cursor) = parse_cursor(&request["cursor"]) else {
        return reset_history(conn, head, request, reader, "cursor_ahead");
    };
    let limit = resolve_history_limit(&request["limit"]);
    let mut links = reader.queued_images.as_ref().map(|q| q.links.clone());
    let since = read_domain_events(conn, head, &cursor, limit + 1, links.as_mut())?;
    let (all_rows, through) = match since {
        EventsResult::Reset(reason) => {
            return reset_history(conn, head, request, reader, reason);
        }
        EventsResult::Ok { rows, through } => (rows, through),
    };

    let mut forms: HashMap<String, ItemForm> = HashMap::new();
    let window_for_admission: &[EventRow] = &all_rows[..all_rows.len().min(limit)];
    let image_admitted = if reader.queued_images.is_some() && !reader.use_stored_client_forms() {
        Some(admit_image_events(
            conn,
            head,
            window_for_admission,
            reader,
        )?)
    } else {
        None
    };

    let fitted = if image_admitted.is_none() {
        Some(fitting_event_count(
            conn,
            head,
            window_for_admission,
            reader.budget_bytes,
            &mut forms,
        )?)
    } else {
        None
    };

    let admitted = image_admitted
        .as_ref()
        .map(|i| i.limit)
        .or_else(|| fitted.as_ref().map(|f| f.limit))
        .unwrap_or(limit);

    let count = if reader.queued_images.is_some() && reader.use_stored_client_forms() {
        halved_event_limit(all_rows.len().min(limit), admitted)
    } else {
        admitted
    };

    let mut row_limit = all_rows.len().min(count);
    let mut cached_snapshot: Option<(Vec<Value>, Vec<Value>)> = image_admitted
        .as_ref()
        .map(|i| (i.items.clone(), i.submissions.clone()));
    let states_ref = fitted.as_ref().map(|f| &f.states);
    let ordered_ids_ref = fitted.as_ref().map(|f| f.ordered_ids.as_slice());

    let mut project = |window: &[EventRow],
                       cached: &mut Option<(Vec<Value>, Vec<Value>)>|
     -> Result<ProjectedBatch, ReadError> {
        let mut touched_vec: Vec<String> = Vec::new();
        let mut touched_set: HashSet<String> = HashSet::new();
        let mut add_touched = |id: String| {
            if touched_set.insert(id.clone()) {
                touched_vec.push(id);
            }
        };
        for row in window {
            for id in &row.item_ids {
                add_touched(id.clone());
            }
            for cid in &row.submission_ids {
                add_touched(submission_key(cid));
            }
        }
        if cached.is_none() {
            *cached = Some(read_history_snapshot(
                conn,
                head,
                &touched_set,
                reader,
                &mut forms,
                states_ref,
                None,
                ordered_ids_ref,
            )?);
        }
        let (snap_items, snap_subs) = cached.as_ref().unwrap();
        let live: HashMap<String, Value> = snap_items
            .iter()
            .filter_map(|it| {
                let id = it["itemId"].as_str()?;
                if touched_set.contains(id) {
                    Some((id.to_owned(), it.clone()))
                } else {
                    None
                }
            })
            .collect();
        let mut matched_items: Vec<Value> = touched_vec
            .iter()
            .filter_map(|id| live.get(id).cloned())
            .collect();
        matched_items.sort_by(|a, b| {
            let sa = a["sequence"].as_i64().unwrap_or(0);
            let sb = b["sequence"].as_i64().unwrap_or(0);
            let ia = a["sequenceIndex"].as_i64().unwrap_or(0);
            let ib = b["sequenceIndex"].as_i64().unwrap_or(0);
            sa.cmp(&sb).then_with(|| ia.cmp(&ib))
        });
        let formed_items: Vec<ItemForm> = matched_items
            .into_iter()
            .map(|it| {
                if let Some(ref img) = image_admitted {
                    if let Some(id) = it["itemId"].as_str() {
                        if let Some(f) = img.forms.get(id) {
                            return f.clone();
                        }
                    }
                }
                reader.form_item(it)
            })
            .collect();
        let removed: Vec<String> = touched_vec
            .iter()
            .filter(|id| !live.contains_key(id.as_str()))
            .cloned()
            .collect();
        let subs: Vec<Value> = snap_subs
            .iter()
            .filter(|s| {
                s["clientMessageId"]
                    .as_str()
                    .is_some_and(|cid| touched_set.contains(&submission_key(cid)))
            })
            .cloned()
            .collect();
        Ok((formed_items, removed, subs))
    };

    let (mut items, mut removed_item_ids, mut subs) =
        project(&all_rows[..row_limit], &mut cached_snapshot)?;
    let mut sub_bytes = submission_bytes_by_item_id(&subs);
    let mut content_bytes = history_content_bytes(&items, &removed_item_ids, &sub_bytes);

    while row_limit > 1 && content_bytes > reader.budget_bytes {
        row_limit = row_limit.div_ceil(2);
        let (next_items, next_removed, next_subs) =
            project(&all_rows[..row_limit], &mut cached_snapshot)?;
        items = next_items;
        removed_item_ids = next_removed;
        subs = next_subs;
        sub_bytes = submission_bytes_by_item_id(&subs);
        content_bytes = history_content_bytes(&items, &removed_item_ids, &sub_bytes);
    }

    if content_bytes > reader.budget_bytes {
        items = items
            .into_iter()
            .map(|f| {
                let s_bytes = f
                    .item
                    .get("itemId")
                    .and_then(Value::as_str)
                    .and_then(|id| sub_bytes.get(id))
                    .copied()
                    .unwrap_or(0);
                if f.bytes + s_bytes > reader.budget_bytes {
                    let over = oversized_history_item(&f.item);
                    let b = json_bytes(&over);
                    ItemForm {
                        item: over,
                        bytes: b,
                    }
                } else {
                    f
                }
            })
            .collect();
        content_bytes = history_content_bytes(&items, &removed_item_ids, &sub_bytes);
    }

    if content_bytes > reader.budget_bytes {
        return reset_history(conn, head, request, reader, "cursor_compacted");
    }

    let has_newer = all_rows.len() > row_limit;
    let last_sequence = if has_newer {
        all_rows[..row_limit]
            .last()
            .map(|r| r.seq)
            .unwrap_or(cursor.sequence)
    } else {
        through
    };
    let latest_turn_item = latest_turn_item(conn, head)?;
    let out_items: Vec<Value> = items.into_iter().map(|f| f.item).collect();
    let page = build_history_page(
        head,
        latest_turn_item.as_ref(),
        &subs,
        "after",
        out_items,
        removed_item_ids,
        cursor.sequence > 0,
        has_newer,
        &cursor,
        Some(&Cursor {
            epoch: cursor.epoch.clone(),
            sequence: last_sequence,
        }),
        None,
        None,
    );
    let mut result = json!({ "ok": true });
    result["page"] = page;
    Ok(result)
}

fn halved_event_limit(mut total: usize, fitting: usize) -> usize {
    while total > 1 && total > fitting {
        total = total.div_ceil(2);
    }
    total.max(1)
}

fn read_domain_events(
    conn: &Connection,
    head: &Head,
    cursor: &Cursor,
    limit: usize,
    mut queue_links: Option<&mut HashMap<String, Vec<String>>>,
) -> Result<EventsResult, ReadError> {
    if cursor.epoch != head.ctx_epoch {
        return Ok(EventsResult::Reset("epoch_changed"));
    }
    if cursor.sequence > head.sequence {
        return Ok(EventsResult::Reset("cursor_ahead"));
    }
    let oldest_sequence = head.retained_sequence + 1;
    if cursor.sequence < oldest_sequence - 1 {
        return Ok(EventsResult::Reset("cursor_compacted"));
    }
    let mut stmt = conn.prepare_cached(
        "SELECT sequence, changes_json FROM journal_events
         WHERE session_id=? AND epoch=? AND sequence>? ORDER BY sequence LIMIT ?",
    )?;
    let stored: Vec<(i64, String)> = stmt
        .query_map(
            params![head.session_id, head.epoch, cursor.sequence, limit as i64],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?
        .collect::<rusqlite::Result<_>>()?;
    let complete = stored.len() < limit;
    for (expected, (seq, _)) in (cursor.sequence + 1..).zip(stored.iter()) {
        if *seq != expected {
            return Ok(EventsResult::Reset("journal_gap"));
        }
    }
    let last_seq = stored.last().map(|(s, _)| *s).unwrap_or(cursor.sequence);
    if complete && last_seq != head.sequence {
        return Ok(EventsResult::Reset("journal_gap"));
    }
    let mut rows = Vec::with_capacity(stored.len());
    for (seq, raw) in &stored {
        let Ok(changes) = serde_json::from_str::<Value>(raw) else {
            return Ok(EventsResult::Reset("schema_unreadable"));
        };
        let Some(items_arr) = changes.get("items").and_then(Value::as_array) else {
            return Ok(EventsResult::Reset("schema_unreadable"));
        };
        if !items_arr
            .iter()
            .all(|it| it.get("itemId").and_then(Value::as_str).is_some())
        {
            return Ok(EventsResult::Reset("schema_unreadable"));
        }
        let Some(subs_arr) = changes.get("submissions").and_then(Value::as_array) else {
            return Ok(EventsResult::Reset("schema_unreadable"));
        };
        if !subs_arr.iter().all(Value::is_string) {
            return Ok(EventsResult::Reset("schema_unreadable"));
        }
        let removed_arr = changes.get("removedItemIds");
        if let Some(rem) = removed_arr {
            if !rem
                .as_array()
                .is_some_and(|a| a.iter().all(Value::is_string))
            {
                return Ok(EventsResult::Reset("schema_unreadable"));
            }
        }
        let mut item_ids: Vec<String> = items_arr
            .iter()
            .filter_map(|it| it["itemId"].as_str().map(str::to_owned))
            .collect();
        if let Some(rem) = removed_arr.and_then(Value::as_array) {
            for r in rem {
                if let Some(s) = r.as_str() {
                    item_ids.push(s.to_owned());
                }
            }
        }
        if let Some(links) = queue_links.as_deref_mut() {
            if let Some(cards) = changes.get("cards").and_then(Value::as_array) {
                for card in cards {
                    if let Some(cid) = card.as_str() {
                        if let Some(known) = links.get(cid) {
                            for k in known {
                                item_ids.push(submission_key(k));
                            }
                        } else {
                            let row = conn
                                .prepare_cached(
                                    "SELECT json_extract(payload_json,'$.recovers'),
                                       json_extract(payload_json,'$.consumedAs')
                                     FROM journal_queue_cards
                                     WHERE session_id=? AND epoch=? AND message_id=?",
                                )?
                                .query_row(params![head.session_id, head.epoch, cid], |r| {
                                    Ok((
                                        r.get::<_, Option<String>>(0)?,
                                        r.get::<_, Option<String>>(1)?,
                                    ))
                                })
                                .optional()?;
                            let mut keys = vec![cid.to_owned()];
                            if let Some((recovers, consumed_as)) = row {
                                if let Some(r) = recovers {
                                    keys.push(r);
                                }
                                if let Some(c) = consumed_as {
                                    keys.push(c);
                                }
                            }
                            for k in &keys {
                                item_ids.push(submission_key(k));
                            }
                            links.insert(cid.to_owned(), keys);
                        }
                    }
                }
            }
        }
        let submission_ids = subs_arr
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect();
        rows.push(EventRow {
            seq: *seq,
            item_ids,
            submission_ids,
        });
    }
    let through = if complete { head.sequence } else { last_seq };
    Ok(EventsResult::Ok { rows, through })
}

struct FittedEvents {
    limit: usize,
    states: HashMap<String, String>,
    ordered_ids: Vec<String>,
}

fn fitting_event_count(
    conn: &Connection,
    head: &Head,
    rows: &[EventRow],
    budget_bytes: usize,
    forms: &mut HashMap<String, ItemForm>,
) -> Result<FittedEvents, ReadError> {
    let mut touched: Vec<Vec<String>> = Vec::with_capacity(rows.len());
    let mut all_unique: Vec<String> = Vec::new();
    let mut seen_all = HashSet::new();
    for row in rows {
        let mut group = Vec::with_capacity(row.item_ids.len() + row.submission_ids.len());
        for id in &row.item_ids {
            group.push(id.clone());
            if seen_all.insert(id.clone()) {
                all_unique.push(id.clone());
            }
        }
        for cid in &row.submission_ids {
            let k = submission_key(cid);
            if seen_all.insert(k.clone()) {
                all_unique.push(k.clone());
            }
            group.push(k);
        }
        touched.push(group);
    }
    let wanted_json = serde_json::to_string(&all_unique).unwrap_or_else(|_| "[]".to_owned());
    let item_bytes = item_bytes_sql("item");
    let known = known_wire_size_sql("item");
    let sub = submission_bytes_sql("item");
    let sql = format!(
        "SELECT item.item_id, item.sequence, item.sequence_index, item.ordinal,
           {item_bytes} AS bytes,
           CASE WHEN {known} THEN 0 ELSE {sub} END AS submission_bytes
         FROM json_each(?) wanted
         CROSS JOIN journal_items item
         WHERE item.session_id=? AND item.epoch=? AND item.item_id=wanted.value AND item.hidden=0"
    );
    struct RowSize {
        sequence: i64,
        sequence_index: i64,
        ordinal: i64,
        bytes: Option<usize>,
        submission_bytes: usize,
    }
    let mut sizes: HashMap<String, RowSize> = HashMap::new();
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut sql_rows = stmt.query(params![wanted_json, head.session_id, head.epoch])?;
    while let Some(r) = sql_rows.next()? {
        sizes.insert(
            r.get(0)?,
            RowSize {
                sequence: r.get(1)?,
                sequence_index: r.get(2)?,
                ordinal: r.get(3)?,
                bytes: r.get::<_, Option<i64>>(4)?.map(|v| v.max(0) as usize),
                submission_bytes: r.get::<_, i64>(5)?.max(0) as usize,
            },
        );
    }
    let null_ids: Vec<String> = sizes
        .iter()
        .filter(|(_, r)| r.bytes.is_none())
        .map(|(id, _)| id.clone())
        .collect();
    let states = read_journal_domain_stop_states(conn, &head.session_id, &head.epoch, &null_ids)?;

    let mut counted: HashSet<String> = HashSet::new();
    let mut total = 0usize;
    let mut count = 0usize;
    for ids in &touched {
        let mut fresh = Vec::new();
        let mut seen_fresh = HashSet::new();
        for id in ids {
            if !counted.contains(id) && seen_fresh.insert(id.clone()) {
                fresh.push(id.clone());
            }
        }
        let stale: Vec<String> = fresh
            .iter()
            .filter(|id| sizes.get(*id).is_some_and(|r| r.bytes.is_none()))
            .cloned()
            .collect();
        let mut current = HashMap::new();
        read_client_forms(conn, head, &stale, &mut current, Some(&states))?;
        let bytes: usize = fresh
            .iter()
            .map(|id| match sizes.get(id) {
                None => 0,
                Some(r) => r
                    .bytes
                    .unwrap_or_else(|| current.get(id).map_or(0, |f| f.bytes) + r.submission_bytes),
            })
            .sum();
        if count > 0 && total + bytes > budget_bytes {
            break;
        }
        for (id, form) in current {
            forms.insert(id, form);
        }
        for id in fresh {
            counted.insert(id);
        }
        total += bytes;
        count += 1;
    }

    let mut ordered: Vec<(String, i64, i64, i64)> = sizes
        .into_iter()
        .map(|(id, r)| (id, r.sequence, r.sequence_index, r.ordinal))
        .collect();
    ordered.sort_by(|a, b| {
        a.1.cmp(&b.1)
            .then_with(|| a.2.cmp(&b.2))
            .then_with(|| a.3.cmp(&b.3))
    });
    let ordered_ids = ordered.into_iter().map(|(id, _, _, _)| id).collect();
    Ok(FittedEvents {
        limit: count.max(1),
        states,
        ordered_ids,
    })
}

struct ImageAdmittedEvents {
    limit: usize,
    items: Vec<Value>,
    submissions: Vec<Value>,
    forms: HashMap<String, ItemForm>,
}

fn admit_image_events(
    conn: &Connection,
    head: &Head,
    rows: &[EventRow],
    reader: &ReaderConfig,
) -> Result<ImageAdmittedEvents, ReadError> {
    let event_ids = |row: &EventRow| -> Vec<String> {
        let mut ids = Vec::with_capacity(row.item_ids.len() + row.submission_ids.len());
        ids.extend(row.item_ids.iter().cloned());
        for cid in &row.submission_ids {
            ids.push(submission_key(cid));
        }
        ids
    };
    let all_ids: Vec<String> = {
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for r in rows {
            for id in event_ids(r) {
                if seen.insert(id.clone()) {
                    out.push(id);
                }
            }
        }
        out
    };
    let states = read_journal_domain_stop_states(conn, &head.session_id, &head.epoch, &all_ids)?;
    let mut items_map: HashMap<String, Value> = HashMap::new();
    let mut items_order: Vec<String> = Vec::new();
    let mut forms_by_id: HashMap<String, ItemForm> = HashMap::new();
    let mut subs_map: HashMap<String, Value> = HashMap::new();
    let mut ordinals: HashMap<String, i64> = HashMap::new();
    let mut visited: HashSet<String> = HashSet::new();
    let mut dummy_forms: HashMap<String, ItemForm> = HashMap::new();
    let mut count = 0usize;
    let mut total = 0usize;

    for row in rows {
        let mut fresh_vec = Vec::new();
        let mut fresh_set = HashSet::new();
        for id in event_ids(row) {
            if !visited.contains(&id) && fresh_set.insert(id.clone()) {
                fresh_vec.push(id);
            }
        }
        dummy_forms.clear();
        let (group_items, group_subs) = read_history_snapshot(
            conn,
            head,
            &fresh_set,
            reader,
            &mut dummy_forms,
            Some(&states),
            Some(&mut ordinals),
            None,
        )?;
        let mut live_forms = Vec::new();
        let mut live_ids = HashSet::new();
        for item in group_items {
            let Some(orig_id) = item["itemId"].as_str().map(str::to_owned) else {
                continue;
            };
            let seq = item["sequence"].clone();
            let seq_idx = item.get("sequenceIndex").cloned();
            let form = reader.form_item(item);
            let mut retained = form.item.as_object().cloned().unwrap_or_default();
            retained.insert("itemId".to_owned(), json!(orig_id));
            retained.insert("sequence".to_owned(), seq);
            if let Some(si) = seq_idx.filter(|v| !v.is_null()) {
                retained.insert("sequenceIndex".to_owned(), si);
            }
            live_ids.insert(orig_id.clone());
            live_forms.push((orig_id, Value::Object(retained), form));
        }
        let sub_bytes = submission_bytes_by_item_id(&group_subs);
        let formed_only: Vec<ItemForm> = live_forms.iter().map(|(_, _, f)| f.clone()).collect();
        let missing_ids: Vec<String> = fresh_vec
            .iter()
            .filter(|id| !live_ids.contains(*id))
            .cloned()
            .collect();
        let bytes = history_content_bytes(&formed_only, &missing_ids, &sub_bytes);
        if count > 0 && total + bytes > reader.budget_bytes {
            break;
        }
        for (id, retained, form) in live_forms {
            if !items_map.contains_key(&id) {
                items_order.push(id.clone());
            }
            items_map.insert(id.clone(), retained);
            forms_by_id.insert(id, form);
        }
        for send in group_subs {
            if let Some(cid) = send["clientMessageId"].as_str().map(str::to_owned) {
                subs_map.insert(cid, send);
            }
        }
        for id in fresh_vec {
            visited.insert(id);
        }
        count += 1;
        total += bytes;
        if total > reader.budget_bytes {
            break;
        }
    }

    let limit = halved_event_limit(rows.len(), count);
    let mut kept = HashSet::new();
    for r in rows.iter().take(limit) {
        for id in event_ids(r) {
            kept.insert(id);
        }
    }
    let final_items: Vec<Value> = items_order
        .into_iter()
        .filter(|id| kept.contains(id))
        .filter_map(|id| items_map.remove(&id))
        .collect();
    let mut final_subs: Vec<Value> = subs_map
        .into_values()
        .filter(|s| {
            s["clientMessageId"]
                .as_str()
                .is_some_and(|cid| kept.contains(&submission_key(cid)))
        })
        .collect();
    final_subs.sort_by(|a, b| {
        let sa = a["submittedAt"].as_i64().unwrap_or(0);
        let sb = b["submittedAt"].as_i64().unwrap_or(0);
        let oa = a["clientMessageId"]
            .as_str()
            .and_then(|id| ordinals.get(id))
            .copied()
            .unwrap_or(0);
        let ob = b["clientMessageId"]
            .as_str()
            .and_then(|id| ordinals.get(id))
            .copied()
            .unwrap_or(0);
        sa.cmp(&sb).then_with(|| oa.cmp(&ob))
    });
    Ok(ImageAdmittedEvents {
        limit: limit.max(1),
        items: final_items,
        submissions: final_subs,
        forms: forms_by_id,
    })
}

#[allow(clippy::too_many_arguments)]
fn read_history_snapshot(
    conn: &Connection,
    head: &Head,
    ids: &HashSet<String>,
    reader: &ReaderConfig,
    forms: &mut HashMap<String, ItemForm>,
    states: Option<&HashMap<String, String>>,
    ordinals: Option<&mut HashMap<String, i64>>,
    ordered_ids: Option<&[String]>,
) -> Result<(Vec<Value>, Vec<Value>), ReadError> {
    let mut wanted: Vec<String> = ids.iter().cloned().collect();
    wanted.sort();
    let db_ordered_ids = match ordered_ids {
        Some(list) => list
            .iter()
            .filter(|id| ids.contains(*id))
            .cloned()
            .collect(),
        None => {
            let wanted_json = serde_json::to_string(&wanted).unwrap_or_else(|_| "[]".to_owned());
            let mut stmt = conn.prepare_cached(
                "SELECT item.item_id FROM json_each(?) wanted
                 CROSS JOIN journal_items item
                 WHERE item.session_id=? AND item.epoch=? AND item.item_id=wanted.value AND item.hidden=0
                 ORDER BY item.sequence, item.sequence_index, item.ordinal",
            )?;
            let rows = stmt
                .query_map(params![wanted_json, head.session_id, head.epoch], |r| {
                    r.get::<_, String>(0)
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        }
    };
    let mut items = read_client_items(conn, head, &db_ordered_ids, forms, states)?;
    let wanted_sources: Vec<String> = reader
        .source_ids()
        .iter()
        .filter(|id| ids.contains(&submission_key(id)))
        .cloned()
        .collect();
    let source_headers = read_source_headers(conn, head, &wanted_sources, None, None, None, false)?;
    for h in source_headers.into_iter().rev() {
        if let Some(src) = &h.source {
            items.push(read_source_body(conn, head, src)?);
        }
    }
    let submissions = item_submissions(conn, head, &wanted, Some(reader), ordinals, None)?;
    Ok((items, submissions))
}
