use crate::ipc::ReadError;
use crate::journal_item::{
    is_stop_note_item_id, project_stop_note_for_turn_state, send_body_fingerprint, submission_key,
};
use crate::journal_rules::is_handover_pending;
use crate::legacy_restore::{
    compare_journal_items_order, fold_queued_hand_off_in_doubt, is_command_turn_item,
    is_unreadable_load_refusal, journal_outcome_source, place_queued_hand_off_in_doubt,
    queued_hand_off_in_doubt, read_answered_turn, read_legacy_cards_list, reported_turn_item_id,
    restore_journal, settled_turn_failure, submission_from_row, submission_personal_for_restore,
    InputSource, OrderedMap, OutcomeSource, ReducerState, RestoreErr,
};
use crate::legacy_storage::{
    has_table, is_sqlite_corruption, is_sqlite_storage_failure, journal_legacy_chat_revision,
    journal_legacy_conversion_source, OriginalConnection,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

const PAGE_ROWS: usize = 512;
const PAGE_BYTES: usize = 1024 * 1024;

pub struct ConversionSession {
    pages: std::vec::IntoIter<Value>,
}

impl ConversionSession {
    pub fn next_page(&mut self) -> Option<Value> {
        self.pages.next()
    }
}

pub fn prepare_conversion(
    orig: Option<&OriginalConnection>,
    dest: &Connection,
    session_id: &str,
) -> Result<Option<(Value, ConversionSession)>, ReadError> {
    let from = journal_legacy_conversion_source(dest, session_id)?;
    let Some(source) = orig else {
        return Ok(None);
    };
    let prepared = match prepare_domain_import(&source.conn, &from)? {
        Some(p) => Some(p),
        None => prepare_empty_conversion(&source.conn, &from)?,
    };
    let Some((mut header, pages)) = prepared else {
        return Ok(None);
    };
    if from != session_id {
        if let Some(o) = header.as_object_mut() {
            o.insert("sessionId".to_owned(), json!(session_id));
            o.insert("sourceRevision".to_owned(), Value::Null);
        }
    }
    Ok(Some((
        header,
        ConversionSession {
            pages: pages.into_iter(),
        },
    )))
}

pub fn compare_legacy_chat(
    orig_result: Result<Option<&OriginalConnection>, ReadError>,
    dest: &Connection,
    session_id: &str,
) -> Result<Value, ReadError> {
    let orig = match orig_result {
        Ok(Some(o)) => o,
        Ok(None) => return Ok(Value::Null),
        Err(ReadError::Sqlite(ref s)) if is_sqlite_corruption(s) => return Ok(Value::Null),
        Err(ref e) => return original_failure(e),
    };
    let held_i = held_items(dest, session_id)?;
    let held_c = held_cards(dest, session_id)?;
    match prepare_domain_import(&orig.conn, session_id) {
        Ok(None) => {
            let rev = match journal_legacy_chat_revision(&orig.conn, session_id) {
                Ok(r) => r.unwrap_or_else(|| "null".to_owned()),
                Err(ref e) => return original_failure(e),
            };
            Ok(json!({ "revision": rev, "held": true }))
        }
        Ok(Some((header, pages))) => {
            let rev = header["sourceRevision"].as_str().unwrap_or("null");
            let held = held_every_item(&held_i, &held_c, &pages);
            Ok(json!({ "revision": rev, "held": held }))
        }
        Err(ref e) => original_failure(e),
    }
}

fn original_failure(err: &ReadError) -> Result<Value, ReadError> {
    if let ReadError::Sqlite(ref s) = err {
        if is_sqlite_storage_failure(s) {
            return Err(ReadError::Sqlite(rusqlite::Error::SqliteFailure(
                *s.sqlite_error().unwrap_or(&rusqlite::ffi::Error::new(13)),
                match s {
                    rusqlite::Error::SqliteFailure(_, message) => message.clone(),
                    _ => None,
                },
            )));
        }
    }
    Ok(json!({ "error": read_error_message(err) }))
}

fn read_error_message(err: &ReadError) -> String {
    match err {
        ReadError::Unsupported => "Unsupported journal reader operation.".to_owned(),
        ReadError::Sqlite(rusqlite::Error::SqliteFailure(_, Some(message))) => message.clone(),
        ReadError::Sqlite(s) => s.to_string(),
        ReadError::Message(m) => m.clone(),
        ReadError::NotIndexed => "journal window needs the whole conversation".to_owned(),
        ReadError::Refusal { code, .. } => (*code).to_owned(),
    }
}

fn held_items(db: &Connection, session_id: &str) -> Result<HashMap<String, i64>, ReadError> {
    let mut stmt = db.prepare_cached(
        "SELECT item_id AS id, MAX(revision) AS revision FROM (
           SELECT item_id, revision FROM journal_items WHERE session_id=?1
           UNION ALL SELECT item_id, ?2 FROM journal_item_tombstones WHERE session_id=?1
         ) GROUP BY item_id",
    )?;
    let mut out = HashMap::new();
    let mut rows = stmt.query(params![session_id, i64::MAX])?;
    while let Some(r) = rows.next()? {
        let id: String = r.get(0)?;
        let rev: i64 = r.get(1)?;
        out.insert(id, rev);
    }
    Ok(out)
}

fn held_cards(db: &Connection, session_id: &str) -> Result<HashSet<String>, ReadError> {
    let mut stmt = db.prepare_cached(
        "SELECT DISTINCT message_id AS id FROM journal_queue_cards WHERE session_id=?",
    )?;
    let mut out = HashSet::new();
    let mut rows = stmt.query([session_id])?;
    while let Some(r) = rows.next()? {
        out.insert(r.get::<_, String>(0)?);
    }
    Ok(out)
}

fn held_every_item(
    held_items: &HashMap<String, i64>,
    held_cards: &HashSet<String>,
    pages: &[Value],
) -> bool {
    for page in pages {
        match page["kind"].as_str() {
            Some("items") => {
                if let Some(rows) = page["rows"].as_array() {
                    for row in rows {
                        let iid = row["item"]["itemId"].as_str().unwrap_or("");
                        let rev = row["item"]["revision"].as_i64().unwrap_or(0);
                        if held_items.get(iid).copied().unwrap_or(-1) < rev {
                            return false;
                        }
                    }
                }
            }
            Some("cards") => {
                if let Some(rows) = page["rows"].as_array() {
                    for card in rows {
                        let st = card["state"].as_str();
                        if matches!(st, Some("waiting") | Some("returned")) {
                            let mid = card["messageId"].as_str().unwrap_or("");
                            if !held_cards.contains(mid) {
                                return false;
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    true
}

fn prepare_empty_conversion(
    source: &Connection,
    session_id: &str,
) -> Result<Option<(Value, Vec<Value>)>, ReadError> {
    let row: Option<(String, String)> = source
        .prepare_cached("SELECT workspace_id, epoch FROM journal_sessions WHERE session_id=?")?
        .query_row([session_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    let Some((workspace_id, epoch)) = row else {
        return Ok(None);
    };
    for table in ["journal_rows", "queued_messages", "journal_outcome_epochs"] {
        if has_table(source, table)? {
            let exists: Option<i64> = source
                .prepare(&format!("SELECT 1 FROM {table} WHERE session_id=? LIMIT 1"))?
                .query_row([session_id], |r| r.get(0))
                .optional()?;
            if exists.is_some() {
                return Ok(None);
            }
        }
    }
    let rev = journal_legacy_chat_revision(source, session_id)?;
    Ok(Some((
        json!({
            "sessionId": session_id,
            "workspaceId": workspace_id,
            "epoch": epoch,
            "sourceRevision": rev,
            "head": {
                "lastSequence": 0,
                "highestFence": 0,
                "contextBoundary": 0,
                "lastActivityAt": 0,
                "derivedTurnItemId": Value::Null,
                "historyOrigin": Value::Null,
                "queueFailureBoundary": 0,
                "queuePauseMarks": {
                    "latestStop": Value::Null,
                    "resumedSequence": 0,
                    "reopenedSequence": 0,
                },
            },
        }),
        Vec::new(),
    )))
}

fn prepare_domain_import(
    db: &Connection,
    session_id: &str,
) -> Result<Option<(Value, Vec<Value>)>, ReadError> {
    let source_revision = journal_legacy_chat_revision(db, session_id)?;
    let Some(load) = restore_journal(db, session_id)? else {
        return Ok(None);
    };
    if load.newer.is_none() && load.damage.is_none() && load.state.last_sequence == 0 {
        return Ok(None);
    }
    if let Some(refusal) = is_unreadable_load_refusal(&load) {
        return Err(refusal);
    }
    let mut state = load.state;
    let outcome_src = match journal_outcome_source(db, session_id, &state.epoch) {
        Ok(s) => s,
        Err(RestoreErr::Fatal(e)) => return Err(e),
        Err(RestoreErr::Newer(_)) => {
            return Err(ReadError::Refusal {
                name: "AgentSessionRefusalError",
                code: "agent_session_journal_unreadable",
                details: json!({ "reason": "journalWrittenByNewerOrca" }),
                message: "Chats were saved by a newer Orca. Update Orca to keep using them.",
            });
        }
        Err(RestoreErr::Damage(_)) => {
            return Err(ReadError::Refusal {
                name: "AgentSessionRefusalError",
                code: "agent_session_journal_unreadable",
                details: json!({ "reason": "journalCorrupt" }),
                message: "Unable to load this chat.",
            });
        }
    };

    let mut cards = current_cards(db, &mut state)?;
    let mut personal_cache: HashMap<String, bool> = HashMap::new();
    let subs_snapshot: Vec<(String, Value)> = state
        .submissions
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    for (id, sub) in &subs_snapshot {
        let p = check_personal(db, &state, outcome_src.as_ref(), &cards, sub)?;
        personal_cache.insert(id.clone(), p);
    }
    place_imported_legacy_queue(db, &mut state, &mut cards, outcome_src.as_ref())?;

    let workspace_id: String = db
        .prepare_cached("SELECT workspace_id FROM journal_sessions WHERE session_id=?")?
        .query_row([session_id], |r| r.get(0))?;

    let mut pause_marks = Map::new();
    pause_marks.insert(
        "latestStop".to_owned(),
        state
            .queue_pause_marks
            .latest_stop
            .clone()
            .unwrap_or(Value::Null),
    );
    if let Some(ref ms) = state.queue_pause_marks.manual_stop {
        pause_marks.insert("manualStop".to_owned(), ms.clone().unwrap_or(Value::Null));
    }
    pause_marks.insert(
        "resumedSequence".to_owned(),
        json!(state.queue_pause_marks.resumed_sequence),
    );
    pause_marks.insert(
        "reopenedSequence".to_owned(),
        json!(state.queue_pause_marks.reopened_sequence),
    );
    if let Some(ref cl) = state.queue_pause_marks.cleared {
        let mut co = Map::new();
        co.insert("sequence".to_owned(), json!(cl.sequence));
        co.insert("operationId".to_owned(), json!(cl.operation_id));
        if cl.lifted {
            co.insert("lifted".to_owned(), json!(true));
        }
        pause_marks.insert("cleared".to_owned(), Value::Object(co));
    }

    let header = json!({
        "sessionId": session_id,
        "workspaceId": workspace_id,
        "epoch": state.epoch,
        "sourceRevision": source_revision,
        "head": {
            "lastSequence": state.last_sequence,
            "highestFence": state.highest_fence,
            "contextBoundary": state.context_boundary,
            "lastActivityAt": state.last_activity_at,
            "derivedTurnItemId": state.derived_turn_scope,
            "historyOrigin": state.history_origin,
            "acceptedHandoverSequence": state.accepted_handover_at,
            "queuePauseMarks": Value::Object(pause_marks),
            "queueFailureBoundary": state.newest_turn.boundary,
        },
    });

    let retired = read_imported_retired_acceptances(db, &state)?;
    let pages = build_import_pages(db, &state, &cards, outcome_src.as_ref(), &retired)?;
    Ok(Some((header, pages)))
}

fn check_personal(
    db: &Connection,
    state: &ReducerState,
    outcome_src: Option<&OutcomeSource>,
    cards: &OrderedMap<String, Value>,
    sub: &Value,
) -> Result<bool, ReadError> {
    let mut map = HashMap::new();
    for (k, v) in cards.iter() {
        map.insert(k.clone(), v.clone());
    }
    match submission_personal_for_restore(db, state, outcome_src, &map, sub) {
        Ok(b) => Ok(b),
        Err(RestoreErr::Fatal(e)) => Err(e),
        Err(RestoreErr::Newer(_)) => Ok(false),
        Err(RestoreErr::Damage(_)) => Ok(false),
    }
}

fn current_cards(
    db: &Connection,
    state: &mut ReducerState,
) -> Result<OrderedMap<String, Value>, ReadError> {
    let mut cards = state.queue_cards.clone();
    let legacy = read_legacy_cards_list(db, &state.session_id, state)?;
    for card in legacy {
        let mid = card["messageId"].as_str().unwrap_or("").to_owned();
        if cards.contains_key(&mid) {
            continue;
        }
        cards.insert(mid.clone(), card.clone());
        let id = card
            .get("consumedAs")
            .and_then(Value::as_str)
            .or_else(|| card.get("recovers").and_then(Value::as_str));
        if let Some(cid) = id {
            if let Some(mut send) = state.submissions.get(&cid.to_owned()).cloned() {
                if queued_hand_off_in_doubt(&send) {
                    state.input_presentations.insert(cid.to_owned());
                    fold_queued_hand_off_in_doubt(&mut send);
                    state.submissions.insert(cid.to_owned(), send.clone());
                    place_queued_hand_off_in_doubt(state, &send);
                }
            }
        }
    }
    Ok(cards)
}

fn place_imported_legacy_queue(
    db: &Connection,
    state: &mut ReducerState,
    cards: &mut OrderedMap<String, Value>,
    outcome_src: Option<&OutcomeSource>,
) -> Result<(), ReadError> {
    if state.legacy.is_none() {
        return Ok(());
    }
    let mut batch: Vec<(Value, Option<Value>)> = state
        .submissions
        .values()
        .filter(|s| is_handover_pending(s))
        .map(|s| {
            let cid = s["clientMessageId"].as_str().unwrap_or("");
            let body = unsent_send_kept_as_card(
                s,
                state.items.get(&submission_key(cid)).map(|i| &i["body"]),
            );
            (s.clone(), body)
        })
        .collect();
    batch.sort_by_key(|(s, _)| {
        s.get("acceptedSequence")
            .and_then(Value::as_i64)
            .unwrap_or(0)
    });
    if batch.is_empty() {
        return Ok(());
    }
    let placed = legacy_queue_positions(state, cards, &batch);
    for (id, pos) in placed {
        if let Some(card) = cards.get_mut(&id) {
            card["position"] = json!(pos);
        } else if let Some((sub, Some(body))) = batch
            .iter()
            .find(|(s, _)| s["clientMessageId"].as_str() == Some(id.as_str()))
        {
            let personal = check_personal(db, state, outcome_src, cards, sub)?;
            let mut obj = Map::new();
            obj.insert("messageId".to_owned(), json!(id));
            obj.insert("body".to_owned(), body.clone());
            obj.insert("position".to_owned(), json!(pos));
            obj.insert(
                "fingerprint".to_owned(),
                json!(send_body_fingerprint(&state.session_id, body)),
            );
            obj.insert("state".to_owned(), json!("waiting"));
            obj.insert("holdReason".to_owned(), Value::Null);
            obj.insert("returnedReason".to_owned(), Value::Null);
            obj.insert("returnedRejection".to_owned(), Value::Null);
            obj.insert("consumedAs".to_owned(), Value::Null);
            obj.insert(
                "queuedAt".to_owned(),
                json!({
                    "epoch": state.epoch,
                    "sequence": sub.get("submittedSequence").and_then(Value::as_i64).unwrap_or(0)
                }),
            );
            obj.insert("deliveryMode".to_owned(), json!("queue"));
            obj.insert("unattended".to_owned(), json!(!personal));
            if let Some(opts) = sub.get("options") {
                obj.insert("options".to_owned(), opts.clone());
            }
            cards.insert(id, Value::Object(obj));
        }
    }
    Ok(())
}

fn unsent_send_kept_as_card(sub: &Value, body: Option<&Value>) -> Option<Value> {
    if sub.get("queuedMessageId").is_some() {
        return None;
    }
    let b = body?;
    if b.get("kind").and_then(Value::as_str) != Some("message") {
        return None;
    }
    let persons = sub
        .get("source")
        .and_then(|s| s.get("kind"))
        .and_then(Value::as_str)
        == Some("user")
        || (sub.get("source").is_none()
            && sub.get("origin").and_then(Value::as_str) == Some("client"));
    let is_cmd = b.get("command").is_some_and(|v| !v.is_null());
    let has_orch = b
        .get("from")
        .and_then(|f| f.get("orchestration"))
        .and_then(|o| o.get("message"))
        .and_then(Value::as_str)
        == Some("mail-notice");
    if persons || is_cmd || has_orch {
        Some(b.clone())
    } else {
        None
    }
}

fn legacy_queue_positions(
    state: &mut ReducerState,
    all_cards: &OrderedMap<String, Value>,
    batch: &[(Value, Option<Value>)],
) -> Vec<(String, usize)> {
    let mut cards: Vec<&Value> = all_cards
        .values()
        .filter(|c| c["state"].as_str() != Some("withdrawn"))
        .collect();
    cards.sort_by(|a, b| {
        a["position"]
            .as_i64()
            .unwrap_or(0)
            .cmp(&b["position"].as_i64().unwrap_or(0))
            .then_with(|| {
                a["messageId"]
                    .as_str()
                    .unwrap_or("")
                    .cmp(b["messageId"].as_str().unwrap_or(""))
            })
    });
    let forced_batch = batch.iter().any(|(s, _)| {
        let cid = s["clientMessageId"].as_str().unwrap_or("");
        state
            .input_entries
            .get(&cid.to_owned())
            .is_some_and(|e| e.witness_card_id.is_some())
    });
    let mut explicit_heads: HashMap<String, String> = HashMap::new();
    let mut explicit_set: HashSet<String> = HashSet::new();
    for (s, _) in batch {
        if s.get("origin").and_then(Value::as_str) == Some("client") {
            if let (Some(cid), Some(qid)) = (
                s["clientMessageId"].as_str(),
                s.get("queuedMessageId").and_then(Value::as_str),
            ) {
                if all_cards
                    .get(&qid.to_owned())
                    .and_then(|c| c.get("consumedAs").and_then(Value::as_str))
                    == Some(cid)
                {
                    explicit_heads.insert(cid.to_owned(), qid.to_owned());
                    explicit_set.insert(qid.to_owned());
                }
            }
        }
    }
    let mut earlier: Vec<String> = Vec::new();
    let mut rest: Vec<&Value> = Vec::new();
    for card in cards {
        let mid = card["messageId"].as_str().unwrap_or("");
        if explicit_set.contains(mid) {
            continue;
        }
        let q_epoch = card["queuedAt"].get("epoch").and_then(Value::as_str);
        if card["state"].as_str() == Some("waiting")
            && !forced_batch
            && q_epoch.is_some_and(|ep| ep != state.epoch)
        {
            earlier.push(mid.to_owned());
        } else {
            rest.push(card);
        }
    }
    let first_cut = batch
        .iter()
        .filter_map(|(s, _)| {
            let cid = s["clientMessageId"].as_str().unwrap_or("");
            state
                .input_entries
                .get(&cid.to_owned())
                .and_then(|e| e.context.get("cut").and_then(Value::as_i64))
        })
        .min()
        .unwrap_or(i64::MAX);

    let mut previous_boundary = 0usize;
    for (i, card) in rest.iter().enumerate() {
        let mid = card["messageId"].as_str().unwrap_or("");
        if card["state"].as_str() == Some("waiting")
            && state.kept_cards.contains_key(mid)
            && state
                .input_cards
                .get(&mid.to_owned())
                .map_or(i64::MIN, |c| c.introduced)
                < first_cut
        {
            previous_boundary = i + 1;
        }
    }

    let mut at: HashMap<usize, Vec<String>> = HashMap::new();
    let mut head: Vec<String> = Vec::new();
    let rest_positions: Vec<i64> = rest
        .iter()
        .map(|c| c["position"].as_i64().unwrap_or(0))
        .collect();
    for (sub, body) in batch {
        let cid = sub["clientMessageId"].as_str().unwrap_or("");
        let id = if body.is_some() {
            Some(cid.to_owned())
        } else {
            explicit_heads.get(cid).cloned()
        };
        let Some(id) = id else { continue };
        if body.is_some() && state.kept_cards.contains_key(&id) {
            continue;
        }
        if body.is_none() && previous_boundary > 0 {
            head.push(id);
            continue;
        }
        let after = {
            let mut legacy = state.legacy.take();
            let pos = legacy
                .as_mut()
                .and_then(|l| l.predecessors_position(state, cid));
            state.legacy = legacy;
            pos
        };
        let low = match after {
            None => 0,
            Some(a) => rest_positions.partition_point(|&p| p <= a),
        };
        let boundary = previous_boundary.max(low);
        previous_boundary = boundary;
        at.entry(boundary).or_default().push(id);
    }

    let mut order: Vec<String> = Vec::new();
    order.extend(earlier);
    order.extend(head);
    for (i, card) in rest.iter().enumerate() {
        if let Some(bucket) = at.get(&i) {
            order.extend(bucket.iter().cloned());
        }
        order.push(card["messageId"].as_str().unwrap_or("").to_owned());
    }
    if let Some(bucket) = at.get(&rest.len()) {
        order.extend(bucket.iter().cloned());
    }
    order
        .into_iter()
        .enumerate()
        .map(|(i, id)| (id, i))
        .collect()
}

fn read_imported_retired_acceptances(
    db: &Connection,
    state: &ReducerState,
) -> Result<OrderedMap<String, Value>, ReadError> {
    let mut accepted = OrderedMap::default();
    let source = match journal_outcome_source(db, &state.session_id, &state.epoch) {
        Ok(Some(s)) => s,
        _ => return Ok(accepted),
    };
    let mut stmt = db.prepare_cached(
        "SELECT value_json FROM journal_outcomes
         WHERE generation=? AND seq<=? AND field='submissions' AND deleted=0 ORDER BY seq DESC",
    )?;
    let mut rows = stmt.query(params![source.generation, source.through])?;
    while let Some(r) = rows.next()? {
        let vj: String = r.get(0)?;
        let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(&vj) else {
            continue;
        };
        let (Some(id), Some(sub)) = (arr.first().and_then(Value::as_str), arr.get(1)) else {
            continue;
        };
        if sub["dispatchState"].as_str() == Some("accepted")
            && !state.submissions.contains_key(&id.to_owned())
            && !accepted.contains_key(&id.to_owned())
        {
            accepted.insert(id.to_owned(), sub.clone());
        }
    }
    Ok(accepted)
}

fn build_import_pages(
    db: &Connection,
    state: &ReducerState,
    cards: &OrderedMap<String, Value>,
    outcome_src: Option<&OutcomeSource>,
    retired_accepted: &OrderedMap<String, Value>,
) -> Result<Vec<Value>, ReadError> {
    let mut pages = Vec::new();

    // 1. items
    let mut items_vec: Vec<(&String, &Value)> = state.items.iter().collect();
    items_vec.sort_by(|(_, a), (_, b)| compare_journal_items_order(a, b));
    let item_rows: Vec<Value> = items_vec
        .into_iter()
        .enumerate()
        .map(|(idx, (key, item))| {
            let (disp_item, turn_item_id, orig_stop_json) = domain_stop_note(state, item);
            let src = state.newest_turn.sources.get(key);
            let failed_at = src.map_or(0, |s| s.failed_at);
            let wit_through = src.map_or(0, |s| s.witnessed_through);
            let rep_turn = reported_turn_item_id(item).map(|r| {
                state
                    .aliases
                    .get(&r.to_owned())
                    .map(String::as_str)
                    .unwrap_or(r)
            });
            let mut obj = Map::new();
            obj.insert("ordinal".to_owned(), json!(idx + 1));
            obj.insert(
                "ownerFence".to_owned(),
                json!(state.item_fences.get(key).copied().unwrap_or(0)),
            );
            obj.insert(
                "executionOwner".to_owned(),
                state
                    .item_execution_owners
                    .get(key)
                    .map(|v| json!(v))
                    .unwrap_or(Value::Null),
            );
            obj.insert("hidden".to_owned(), json!(!state.presentation_member(key)));
            obj.insert(
                "queueCommandTurn".to_owned(),
                json!(is_command_turn_item(item)),
            );
            obj.insert(
                "queueFailedOutcome".to_owned(),
                json!(settled_turn_failure(item)),
            );
            obj.insert("queueFailedAt".to_owned(), json!(failed_at));
            obj.insert(
                "queueFailureWitnessedThrough".to_owned(),
                json!(wit_through),
            );
            obj.insert(
                "queueFailureReportTurnItemId".to_owned(),
                rep_turn.map(|s| json!(s)).unwrap_or(Value::Null),
            );
            obj.insert("item".to_owned(), item.clone());
            obj.insert(
                "turnItemId".to_owned(),
                turn_item_id.map(|s| json!(s)).unwrap_or(Value::Null),
            );
            obj.insert(
                "originalStopNoteJson".to_owned(),
                orig_stop_json.map(|s| json!(s)).unwrap_or(Value::Null),
            );
            if let Some(d) = disp_item {
                obj.insert("displayed".to_owned(), d);
            }
            Value::Object(obj)
        })
        .collect();
    push_paged(&mut pages, "items", item_rows);

    // 2. tombstones
    let tomb_rows: Vec<Value> = state
        .tombstones
        .iter()
        .map(|(iid, rev)| json!({ "itemId": iid, "revision": rev }))
        .collect();
    push_paged(&mut pages, "tombstones", tomb_rows);

    // 3. aliases
    let mut alias_keys: Vec<String> = state.aliases.keys().cloned().collect();
    let mut seen_alias: HashSet<String> = alias_keys.iter().cloned().collect();
    for k in state.item_echoes.keys() {
        if seen_alias.insert(k.clone()) {
            alias_keys.push(k.clone());
        }
    }
    let alias_rows: Vec<Value> = alias_keys
        .into_iter()
        .map(|pid| {
            let iid = state.aliases.get(&pid).map(String::as_str).unwrap_or(&pid);
            let mut obj = Map::new();
            obj.insert("providerItemId".to_owned(), json!(pid));
            obj.insert("itemId".to_owned(), json!(iid));
            if let Some(ev) = state.item_echoes.get(&pid) {
                obj.insert("echo".to_owned(), json!({ "value": ev }));
            }
            Value::Object(obj)
        })
        .collect();
    push_paged(&mut pages, "aliases", alias_rows);

    // 4. attempts
    let mut attempt_rows = Vec::new();
    for sub in state.submissions.values() {
        let cid = sub["clientMessageId"].as_str().unwrap_or("");
        let personal = check_personal(db, state, outcome_src, cards, sub)?;
        let ord = state
            .input_ordinal(cid)
            .map(|o| o as i64)
            .unwrap_or_else(|| {
                sub.get("submittedSequence")
                    .and_then(Value::as_i64)
                    .unwrap_or(0)
            });
        attempt_rows.push(restored_domain_submission(state, sub, ord, personal, None));
    }
    let mut ret_ids: Vec<String> = state.input_sources.keys().cloned().collect();
    let mut ret_seen: HashSet<String> = ret_ids.iter().cloned().collect();
    for k in retired_accepted.keys() {
        if ret_seen.insert(k.clone()) {
            ret_ids.push(k.clone());
        }
    }
    for id in ret_ids {
        if state.submissions.contains_key(&id) {
            continue;
        }
        let sub = retired_accepted.get(&id).cloned().or_else(|| {
            state.input_sources.get(&id).map(|s| match s {
                InputSource::Submission(row) => submission_from_row(row),
                InputSource::OutcomeAdmission { submission, .. } => submission.clone(),
            })
        });
        let Some(sub) = sub else { continue };
        let ord = state
            .input_ordinal(&id)
            .map(|o| o as i64)
            .unwrap_or_else(|| {
                sub.get("submittedSequence")
                    .and_then(Value::as_i64)
                    .unwrap_or(0)
            });
        let personal = retired_accepted.contains_key(&id)
            && check_personal(db, state, outcome_src, cards, &sub)?;
        attempt_rows.push(restored_domain_submission(
            state,
            &sub,
            ord,
            personal,
            Some(false),
        ));
    }
    push_paged(&mut pages, "attempts", attempt_rows);

    // 5. removed-turns
    let rt_rows: Vec<Value> = state
        .removed_turn_ids
        .iter()
        .map(|tid| json!({ "turnId": tid }))
        .collect();
    push_paged(&mut pages, "removed-turns", rt_rows);

    // 6. receipts
    let rec_rows: Vec<Value> = state.receipts.values().cloned().collect();
    push_paged(&mut pages, "receipts", rec_rows);

    // 7. settlements
    let set_rows: Vec<Value> = state
        .applied_settlement_ids
        .iter()
        .map(|sid| json!({ "settlementId": sid }))
        .collect();
    push_paged(&mut pages, "settlements", set_rows);

    // 8. input-end-observations
    let end_rows: Vec<Value> = state
        .input_ends
        .iter()
        .map(|(k, v)| json!({ "sourceItemKey": k, "observation": v }))
        .collect();
    push_paged(&mut pages, "input-end-observations", end_rows);

    // 9. cards
    let card_rows: Vec<Value> = cards.values().cloned().collect();
    push_paged(&mut pages, "cards", card_rows);

    // 10. queue-clear-members
    let qc_rows: Vec<Value> = state
        .queue_pause_marks
        .cleared
        .as_ref()
        .map(|c| {
            c.message_ids
                .iter()
                .map(|mid| json!({ "messageId": mid }))
                .collect()
        })
        .unwrap_or_default();
    push_paged(&mut pages, "queue-clear-members", qc_rows);

    // 11. activity
    let act_rows: Vec<Value> = state
        .provider_activity_at
        .iter()
        .map(|(f, at)| json!({ "fence": f, "lastActivityAt": at }))
        .collect();
    push_paged(&mut pages, "activity", act_rows);

    Ok(pages)
}

fn push_paged(pages: &mut Vec<Value>, kind: &str, rows: Vec<Value>) {
    let mut page: Vec<Value> = Vec::new();
    let mut bytes = 0usize;
    for row in rows {
        let size = serde_json::to_string(&row).map_or(0, |s| s.len());
        if !page.is_empty() && (page.len() == PAGE_ROWS || bytes + size > PAGE_BYTES) {
            pages.push(json!({ "kind": kind, "rows": page }));
            page = Vec::new();
            bytes = 0;
        }
        page.push(row);
        bytes += size;
    }
    if !page.is_empty() {
        pages.push(json!({ "kind": kind, "rows": page }));
    }
}

fn domain_stop_note(
    state: &ReducerState,
    item: &Value,
) -> (Option<Value>, Option<String>, Option<String>) {
    let body = &item["body"];
    let iid = item["itemId"].as_str().unwrap_or("");
    if body.get("kind").and_then(Value::as_str) != Some("status")
        || body
            .get("failure")
            .and_then(|f| f.get("kind"))
            .and_then(Value::as_str)
            != Some("cancelUnconfirmed")
        || item["turnScope"].get("kind").and_then(Value::as_str) != Some("turn")
        || !is_stop_note_item_id(iid)
    {
        return (None, None, None);
    }
    let tid = item["turnScope"]["turnItemId"].as_str().unwrap_or("");
    let turn_state = state.items.get(&tid.to_owned()).and_then(|t| {
        let tb = &t["body"];
        match tb.get("kind").and_then(Value::as_str) {
            Some("turn") => tb.get("state").and_then(Value::as_str).map(str::to_owned),
            Some("status") => tb
                .get("turnLifecycle")
                .and_then(|tl| tl.get("state"))
                .and_then(Value::as_str)
                .map(str::to_owned),
            _ => None,
        }
    });
    let orig_json = serde_json::to_string(body).ok();
    let projected = project_stop_note_for_turn_state(item.clone(), turn_state.as_deref());
    let changed = if projected["body"] == *body {
        None
    } else {
        Some(projected)
    };
    (changed, Some(tid.to_owned()), orig_json)
}

fn restored_domain_submission(
    state: &ReducerState,
    sub: &Value,
    ordinal: i64,
    admitted_personal: bool,
    current: Option<bool>,
) -> Value {
    let cid = sub["clientMessageId"].as_str().unwrap_or("");
    let source = state.input_sources.get(&cid.to_owned());
    let handover = state.input_handovers.get(cid);
    let place = state.queued_hand_off_places.get(&cid.to_owned());
    let rejected = state.input_rejections.get(cid);

    let seq = source
        .and_then(|s| s.sequence())
        .or_else(|| sub.get("submittedSequence").and_then(Value::as_i64))
        .unwrap_or(0);
    let idx = match source {
        Some(InputSource::OutcomeAdmission { item, .. }) => item
            .get("sequenceIndex")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        _ => 0,
    };

    let original_placement: Option<Value> = match source {
        Some(InputSource::OutcomeAdmission { item, .. }) => {
            let mut o = item.as_object().cloned().unwrap_or_default();
            o.remove("body");
            Some(Value::Object(o))
        }
        Some(InputSource::Submission(row)) => {
            let mut o = Map::new();
            o.insert("itemId".to_owned(), json!(submission_key(cid)));
            o.insert("revision".to_owned(), json!(0));
            o.insert("sequence".to_owned(), row["seq"].clone());
            o.insert("observedAt".to_owned(), row["ts"].clone());
            if row.get("recovered").and_then(Value::as_bool) == Some(true) {
                o.insert("recoveredAt".to_owned(), row["ts"].clone());
                o.insert("recovered".to_owned(), json!(true));
            }
            o.insert("turnScope".to_owned(), json!({ "kind": "thread" }));
            for k in [
                "agentId",
                "parentAgentId",
                "providerParentRef",
                "producerKind",
                "attempt",
            ] {
                if let Some(v) = row.get(k).filter(|v| !v.is_null()) {
                    o.insert(k.to_owned(), v.clone());
                }
            }
            Some(Value::Object(o))
        }
        None => None,
    };

    let mut adm = Map::new();
    adm.insert(
        "body".to_owned(),
        source
            .and_then(|s| s.body())
            .cloned()
            .unwrap_or(Value::Null),
    );
    if let Some(sp) = original_placement {
        adm.insert("sourcePlacement".to_owned(), sp);
    }
    let provider_handle = match source {
        Some(InputSource::Submission(row)) => {
            row.get("providerHandle").cloned().unwrap_or(Value::Null)
        }
        _ => Value::Null,
    };
    adm.insert("providerHandle".to_owned(), provider_handle);
    adm.insert(
        "fence".to_owned(),
        json!(source.map_or_else(|| sub["fence"].as_i64().unwrap_or(0), |s| s.fence())),
    );
    adm.insert(
        "scope".to_owned(),
        source
            .and_then(|s| s.scope())
            .cloned()
            .unwrap_or(Value::Null),
    );
    let fam_id = source
        .and_then(|s| s.family())
        .or_else(|| sub.get("queuedMessageId").and_then(Value::as_str))
        .map(|s| json!(s))
        .unwrap_or(Value::Null);
    adm.insert("familyId".to_owned(), fam_id);
    let req_val = source.map(|s| match s {
        InputSource::Submission(r) => r,
        InputSource::OutcomeAdmission { submission, .. } => submission,
    });
    adm.insert(
        "origin".to_owned(),
        req_val
            .and_then(|r| r.get("origin"))
            .cloned()
            .unwrap_or(Value::Null),
    );
    adm.insert(
        "sourceKind".to_owned(),
        req_val
            .and_then(|r| r.get("source"))
            .and_then(|s| s.get("kind"))
            .cloned()
            .unwrap_or(Value::Null),
    );
    adm.insert(
        "options".to_owned(),
        req_val
            .and_then(|r| r.get("options"))
            .cloned()
            .unwrap_or(Value::Null),
    );

    let handover_val = match handover {
        Some(ho) => {
            let mut o = Map::new();
            o.insert("sequence".to_owned(), ho["seq"].clone());
            o.insert("at".to_owned(), ho["ts"].clone());
            o.insert("fence".to_owned(), ho["fence"].clone());
            o.insert(
                "scope".to_owned(),
                ho.get("turnScope").cloned().unwrap_or(Value::Null),
            );
            if ho.get("recovered").and_then(Value::as_bool) == Some(true) {
                o.insert("recovered".to_owned(), json!(true));
            }
            Value::Object(o)
        }
        None => Value::Null,
    };

    let handover_place_val = match place {
        Some(p) => {
            let mut o = Map::new();
            o.insert("sequence".to_owned(), p["sequence"].clone());
            o.insert("at".to_owned(), p["observedAt"].clone());
            if let Some(sc) = p.get("turnScope") {
                o.insert("scope".to_owned(), sc.clone());
            }
            Value::Object(o)
        }
        None => Value::Null,
    };

    let rej_val = match rejected {
        Some(rej) => {
            let is_event = rej.get("kind").is_some();
            let mut o = Map::new();
            let rseq = if is_event {
                rej.get("seq").and_then(Value::as_i64)
            } else {
                rej.get("submittedSequence").and_then(Value::as_i64)
            }
            .unwrap_or(0);
            let rat = if is_event {
                rej.get("ts").and_then(Value::as_i64)
            } else {
                rej.get("resolvedAt")
                    .or_else(|| rej.get("submittedAt"))
                    .and_then(Value::as_i64)
            }
            .unwrap_or(0);
            o.insert("sequence".to_owned(), json!(rseq));
            o.insert("at".to_owned(), json!(rat));
            o.insert("fence".to_owned(), rej["fence"].clone());
            o.insert("reason".to_owned(), rej["reason"].clone());
            o.insert(
                "fact".to_owned(),
                rej.get("rejection").cloned().unwrap_or(Value::Null),
            );
            o.insert(
                "recovered".to_owned(),
                json!(rej.get("recovered").and_then(Value::as_bool) == Some(true)),
            );
            o.insert(
                "keptMessageId".to_owned(),
                rej.get("keptAsQueuedMessageId")
                    .cloned()
                    .unwrap_or(Value::Null),
            );
            if let Some(ait) = rej.get("answeredInTurn") {
                o.insert("answeredInTurn".to_owned(), read_answered_turn(ait));
            }
            Value::Object(o)
        }
        None => Value::Null,
    };

    let carries: Vec<String> = state
        .stopped_history_carried
        .get(&cid.to_owned())
        .cloned()
        .unwrap_or_default();

    let mut out = Map::new();
    out.insert("submission".to_owned(), sub.clone());
    out.insert("sequence".to_owned(), json!(seq));
    out.insert("index".to_owned(), json!(idx));
    out.insert("ordinal".to_owned(), json!(ordinal));
    out.insert(
        "candidate".to_owned(),
        json!(state.input_candidates.contains(cid)),
    );
    out.insert("admittedPersonal".to_owned(), json!(admitted_personal));
    out.insert(
        "echoObserved".to_owned(),
        json!(state.input_echoes.contains(&submission_key(cid))),
    );
    out.insert("ended".to_owned(), json!(state.input_ended.contains(cid)));
    out.insert("admission".to_owned(), Value::Object(adm));
    out.insert("handover".to_owned(), handover_val);
    out.insert("handoverPlace".to_owned(), handover_place_val);
    out.insert("carries".to_owned(), json!(carries));
    out.insert("rejection".to_owned(), rej_val);
    out.insert(
        "presentationMember".to_owned(),
        json!(state.input_presentations.contains(cid)),
    );
    out.insert(
        "normalizedHandOff".to_owned(),
        json!(state.normalized_hand_offs.contains(cid)),
    );
    if let Some(cur) = current {
        out.insert("current".to_owned(), json!(cur));
    }
    Value::Object(out)
}
