use crate::bot_quiet_answer::{is_quiet_bot_result, strip_quiet_bot_marker, TaskTeardown};
use crate::database_read::index_exists;
use crate::database_read::{req_i64, req_str};
use crate::ipc::ReadError;
use crate::journal_item::{
    canonical_item_id, context_epoch, display_turn_state, hydrate_stored_item_value,
    parse_item_key, read_journal_domain_stop_states, resolve_journal_domain_display, sha256_hex,
    submission_key, ParsedItemKey, AGENT_SESSION_ITEM_WIRE_VERSION,
};
use crate::journal_rules::{
    classify_dispatch_rejection, compare_item_ids, is_command_entry, is_command_turn_with,
    is_context_clear, is_handover_pending, is_queued_submission, is_root_item,
    is_unanswered_dispatch, latest_structured_prompt, parse_json_str, read_failure_fact, read_turn,
    slice_utf16, turn_outcome, turn_verdict, BOT_CREATED_STATUS_LABEL,
    DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED, DISPATCH_DOUBT_WRITE_OUTCOME_UNKNOWN,
};
use crate::point_inputs::{
    custody_facts, query_recoverable_submissions, query_submission_by_id,
    query_unsettled_submissions, select_queue_card,
};
use crate::point_items::{newest_turn_or_clear, read_goal_items};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet, VecDeque};

const PAGE: usize = 128;
const MAX_SAFE_INT: i64 = 9_007_199_254_740_991;
const USAGE_LIMIT_CHAIN_LIMIT: usize = 5;
const MAX_FIELD_LEN: usize = 200;
const MAX_TOOL_INPUT_LEN: usize = 160;
const MAX_ASYNC_TEXT_LEN: usize = 8000;

pub fn read_work_for_history(
    conn: &Connection,
    session: &str,
    epoch: &str,
    input: &Value,
) -> Result<Value, ReadError> {
    let work_kind = match input["operation"]["kind"].as_str() {
        Some("state") => Some("state"),
        Some("input") => Some("input"),
        _ => None,
    };
    let mut ctx = StatusContext::new(conn, session, epoch, work_kind)?;
    if work_kind.is_some() {
        ctx.prepare_work()?;
    }
    read_work(&mut ctx, input)
}

pub fn read_status_or_work(
    conn: &Connection,
    session: &str,
    epoch: &str,
    kind: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    match kind {
        "generation" => read_generation(conn, session, epoch, &op["input"]),
        "request-failure" => read_request_failure(conn, session, epoch, op),
        "running-request" => read_running_request(conn, session, epoch, op),
        "work" => {
            let ans = read_work_for_history(conn, session, epoch, &op["input"])?;
            Ok(json!({ "kind": "work", "answer": ans }))
        }
        "observer" => read_observer(conn, session, epoch, &op["input"]),
        "status-indicators" => {
            let mut ctx = StatusContext::new(conn, session, epoch, None)?;
            let ind = read_status_indicators(&mut ctx, &op["input"], None, None)?;
            Ok(json!({ "kind": "status-indicators", "indicators": ind }))
        }
        "status-state" => {
            let mut ctx = StatusContext::new(conn, session, epoch, None)?;
            let fence = op.get("currentFence").and_then(Value::as_i64);
            let st = read_status_state(&mut ctx, fence, None, false)?;
            Ok(json!({ "kind": "status-state", "status": st }))
        }
        "usage-limit-cut" => {
            let mut ctx = StatusContext::new(conn, session, epoch, None)?;
            let cut = read_usage_limit_cut(&mut ctx, 0)?;
            Ok(json!({ "kind": "usage-limit-cut", "cut": cut }))
        }
        "usage-limit-cut-bounded" => {
            let max_rows = req_i64(op, "maxRows")?.max(0) as usize;
            let mut ctx = StatusContext::new(conn, session, epoch, None)?;
            let (bounded, cut) = read_usage_limit_cut_bounded(&mut ctx, max_rows, 0)?;
            Ok(json!({ "kind": "usage-limit-cut-bounded", "bounded": bounded, "cut": cut }))
        }
        "orca-stop-cut" => {
            let mut ctx = StatusContext::new(conn, session, epoch, None)?;
            let cut = read_orca_stop_cut(&mut ctx, 0)?;
            Ok(json!({ "kind": "orca-stop-cut", "cut": cut }))
        }
        _ => Err(ReadError::Unsupported),
    }
}

pub fn read_queue_eligible_input_card(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    if op.get("resolved").is_some_and(|v| !v.is_null()) {
        let mut ctx = StatusContext::new(conn, session, epoch, Some("input"))?;
        let prior = &op["resolved"];
        let cursor = json!({ "epoch": ctx.ctx_epoch, "sequence": ctx.sequence });
        let physical = json!({ "epoch": ctx.epoch, "sequence": ctx.sequence });
        let authority = op["authority"].clone();
        let reusable = prior["result"]["kind"].as_str() == Some("state")
            && prior["cursor"] == cursor
            && prior["physicalCursor"] == physical
            && prior["authority"] == authority;
        let work = if reusable {
            let state = prior["result"]["state"].clone();
            let res = read_work_input(&mut ctx, op, &state, |c| {
                resolved_input_eligibility(c, &state)
            })?;
            json!({
                "cursor": cursor,
                "physicalCursor": physical,
                "authority": authority,
                "result": res,
            })
        } else {
            ctx.prepare_work()?;
            let req = json!({
                "authority": authority,
                "operation": {
                    "kind": "input",
                    "now": op["now"],
                    "facts": op["facts"],
                    "allowSteer": op["allowSteer"],
                }
            });
            read_work(&mut ctx, &req)?
        };
        if work["result"]["kind"].as_str() != Some("input") {
            return Err(ReadError::Message(
                "journal queue work answer changed kind".to_owned(),
            ));
        }
        let card = work["result"]["queue"]
            .get("card")
            .cloned()
            .unwrap_or(Value::Null);
        return Ok(json!({
            "kind": "queue",
            "result": {
                "kind": "eligible-input-card",
                "card": card,
                "work": work,
            }
        }));
    }

    let mut ctx = StatusContext::new(conn, session, epoch, None)?;
    let authority = &op["authority"];
    let allow_steer = op["allowSteer"].as_bool().unwrap_or(false);
    let now = req_i64(op, "now")?;
    let policy = WorkPolicy::from_authority(&mut ctx, authority)?;
    let elig = input_eligibility(&mut ctx, &policy)?;
    let card =
        pick_eligible_queue_card(conn, session, epoch, &op["facts"], now, allow_steer, &elig)?;
    Ok(json!({
        "kind": "queue",
        "result": {
            "kind": "eligible-input-card",
            "card": card,
        }
    }))
}

// ---------- SQLite & StatusContext ----------

#[derive(Clone)]
struct CachedItem {
    item: Value,
    displayed: Value,
    hidden: bool,
    fence: i64,
}

#[derive(Clone, Copy)]
struct Pos {
    sequence: i64,
    sequence_index: i64,
    ordinal: i64,
}

impl Pos {
    fn cmp_pos(self, other: Self) -> std::cmp::Ordering {
        self.sequence
            .cmp(&other.sequence)
            .then_with(|| self.sequence_index.cmp(&other.sequence_index))
            .then_with(|| self.ordinal.cmp(&other.ordinal))
    }
}

struct StatusContext<'a> {
    conn: &'a Connection,
    session: &'a str,
    epoch: &'a str,
    ctx_epoch: String,
    sequence: i64,
    last_activity_at: Value,
    submission_count: i64,
    stop: Value,
    work_floor: Option<i64>,
    raw_work_floor: Option<i64>,
    record_json: Option<String>,
    items: HashMap<String, Option<CachedItem>>,
    submissions: HashMap<String, Option<Value>>,
    ordinals: HashMap<String, Option<i64>>,
    recoverable: Option<Vec<Value>>,
    unsettled: Option<Vec<Value>>,
    seeds: HashMap<Option<i64>, Vec<Value>>,
    prepared_raw_boundary: Option<Vec<(Value, Pos)>>,
    prepared_boundary: Option<Vec<(Value, Pos)>>,
    prepared_pending_prompts: Option<Vec<(Value, Pos)>>,
}

type WorkCacheRow = (
    String,
    Option<String>,
    Option<i64>,
    Option<String>,
    bool,
    i64,
);

impl<'a> StatusContext<'a> {
    fn new(
        conn: &'a Connection,
        session: &'a str,
        epoch: &'a str,
        work: Option<&str>,
    ) -> Result<Self, ReadError> {
        let extra_work = if work.is_some() {
            ",(SELECT sequence FROM journal_items INDEXED BY journal_items_context_clear
               WHERE session_id=head.session_id AND epoch=head.epoch AND hidden=0 AND context_clear=1
               ORDER BY sequence DESC LIMIT 1) AS work_floor,
              (SELECT sequence FROM journal_items INDEXED BY journal_items_raw_context_clear
               WHERE session_id=head.session_id AND epoch=head.epoch AND context_clear=1
               ORDER BY sequence DESC LIMIT 1) AS raw_work_floor"
        } else {
            ", NULL AS work_floor, NULL AS raw_work_floor"
        };
        let extra_input = if work == Some("input") {
            ",(SELECT record_json FROM agent_session_records WHERE session_id=head.session_id) AS record_json"
        } else {
            ", NULL AS record_json"
        };
        let sql = format!(
            "SELECT context_boundary, last_sequence, last_activity_at, queue_latest_stop_json,
               (SELECT COALESCE(MAX(ordinal),-1)+1 FROM journal_submission_attempts WHERE session_id=? AND epoch=?) AS submission_count
               {extra_work} {extra_input}
             FROM journal_chat_state head WHERE session_id=? AND epoch=?"
        );
        let row = conn
            .query_row(&sql, params![session, epoch, session, epoch], |r| {
                let boundary = r.get::<_, i64>(0)?;
                let seq = r.get::<_, i64>(1)?;
                let act_f = r.get::<_, f64>(2)?;
                let stop_raw = r.get::<_, Option<String>>(3)?;
                let sub_cnt = r.get::<_, i64>(4)?;
                let wf = r.get::<_, Option<i64>>(5)?;
                let rwf = r.get::<_, Option<i64>>(6)?;
                let rec = r.get::<_, Option<String>>(7)?;
                Ok((boundary, seq, act_f, stop_raw, sub_cnt, wf, rwf, rec))
            })
            .optional()?
            .ok_or_else(|| {
                ReadError::Message("journal status read targets a retired chat epoch".to_owned())
            })?;
        let (boundary, sequence, act_f, stop_raw, submission_count, wf, rwf, record_json) = row;
        let stop = match stop_raw {
            Some(s) => parse_json_str(&s)?,
            None => Value::Null,
        };
        let work_floor = work.map(|_| wf.unwrap_or(0));
        let raw_work_floor = work.map(|_| rwf.unwrap_or(0));
        Ok(Self {
            conn,
            session,
            epoch,
            ctx_epoch: context_epoch(epoch, boundary),
            sequence,
            last_activity_at: json!(act_f),
            submission_count,
            stop,
            work_floor,
            raw_work_floor,
            record_json,
            items: HashMap::new(),
            submissions: HashMap::new(),
            ordinals: HashMap::new(),
            recoverable: None,
            unsettled: None,
            seeds: HashMap::new(),
            prepared_raw_boundary: None,
            prepared_boundary: None,
            prepared_pending_prompts: None,
        })
    }

    fn current(&mut self, id: &str) -> Result<Option<CachedItem>, ReadError> {
        if let Some(found) = self.items.get(id) {
            return Ok(found.clone());
        }
        let row = self
            .conn
            .query_row(
                "SELECT payload_json, wire_version, wire_json, hidden, COALESCE(execution_owner, owner_fence) AS fence
                 FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?",
                params![self.session, self.epoch, id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<i64>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, i64>(3)? != 0,
                        r.get::<_, i64>(4)?,
                    ))
                },
            )
            .optional()?;
        match row {
            None => {
                self.items.insert(id.to_owned(), None);
                Ok(None)
            }
            Some((pj, wv, wj, hidden, fence)) => {
                let states = if wv != Some(AGENT_SESSION_ITEM_WIRE_VERSION) {
                    read_journal_domain_stop_states(
                        self.conn,
                        self.session,
                        self.epoch,
                        &[id.to_owned()],
                    )?
                } else {
                    HashMap::new()
                };
                let parsed = parse_json_str(&pj)?;
                let item = hydrate_stored_item_value(
                    self.conn,
                    self.session,
                    self.epoch,
                    parsed,
                    None,
                    None,
                )?;
                let ts = display_turn_state(&item, &states);
                let displayed = resolve_journal_domain_display(item.clone(), wv, wj.as_deref(), ts);
                let c = CachedItem {
                    item,
                    displayed,
                    hidden,
                    fence,
                };
                self.items.insert(id.to_owned(), Some(c.clone()));
                Ok(Some(c))
            }
        }
    }

    fn item(&mut self, id: &str) -> Result<Option<Value>, ReadError> {
        Ok(self.current(id)?.map(|c| c.item))
    }

    fn displayed(&mut self, id: &str) -> Result<Option<Value>, ReadError> {
        Ok(self.current(id)?.filter(|c| !c.hidden).map(|c| c.displayed))
    }

    fn item_fence(&mut self, id: &str) -> Result<Option<i64>, ReadError> {
        Ok(self.current(id)?.map(|c| c.fence))
    }

    fn remember_work_rows(&mut self, rows: Vec<WorkCacheRow>) -> Result<(), ReadError> {
        let stale: Vec<String> = rows
            .iter()
            .filter(|r| r.1.is_some() && r.2 != Some(AGENT_SESSION_ITEM_WIRE_VERSION))
            .map(|r| r.0.clone())
            .collect();
        let states = if stale.is_empty() {
            HashMap::new()
        } else {
            read_journal_domain_stop_states(self.conn, self.session, self.epoch, &stale)?
        };
        for (id, pj_opt, wv, wj, hidden, fence) in rows {
            if self.items.contains_key(&id) {
                continue;
            }
            let Some(pj) = pj_opt else {
                self.items.insert(id, None);
                continue;
            };
            let parsed = parse_json_str(&pj)?;
            let item =
                hydrate_stored_item_value(self.conn, self.session, self.epoch, parsed, None, None)?;
            let ts = display_turn_state(&item, &states);
            let displayed = resolve_journal_domain_display(item.clone(), wv, wj.as_deref(), ts);
            self.items.insert(
                id,
                Some(CachedItem {
                    item,
                    displayed,
                    hidden,
                    fence,
                }),
            );
        }
        Ok(())
    }

    fn prepare_work(&mut self) -> Result<(), ReadError> {
        let sql = "WITH raw_boundary AS (
              SELECT 'raw' AS selection, item_id FROM journal_items INDEXED BY journal_items_raw_turn_marker
              WHERE session_id=?1 AND epoch=?2 AND turn_marker=1 ORDER BY sequence DESC, ordinal DESC LIMIT 1),
            visible_boundary AS (
              SELECT 'boundary' AS selection, item_id FROM journal_items INDEXED BY journal_items_turn_marker
              WHERE session_id=?1 AND epoch=?2 AND hidden=0 AND turn_marker=1 ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1),
            wanted AS (
              SELECT selection, item_id FROM raw_boundary UNION ALL
              SELECT selection, item_id FROM visible_boundary UNION ALL
              SELECT 'pending-prompts', item_id FROM journal_items INDEXED BY journal_items_status_pending
              WHERE session_id=?1 AND epoch=?2 AND hidden=0 AND kind IN ('approval','question') AND lifecycle_state='pending')
            SELECT wanted.selection, item.item_id, item.sequence, item.sequence_index, item.ordinal,
              item.payload_json, item.wire_version, item.wire_json, item.hidden,
              COALESCE(item.execution_owner, item.owner_fence) AS fence
            FROM wanted CROSS JOIN journal_items item
            WHERE item.session_id=?1 AND item.epoch=?2 AND item.item_id=wanted.item_id";
        let mut raw_rows = Vec::new();
        {
            let mut stmt = self.conn.prepare_cached(sql)?;
            let mut rows = stmt.query(params![self.session, self.epoch])?;
            while let Some(r) = rows.next()? {
                raw_rows.push((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    Pos {
                        sequence: r.get(2)?,
                        sequence_index: r.get(3)?,
                        ordinal: r.get(4)?,
                    },
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, Option<i64>>(6)?,
                    r.get::<_, Option<String>>(7)?,
                    r.get::<_, i64>(8)? != 0,
                    r.get::<_, i64>(9)?,
                ));
            }
        }
        raw_rows.sort_by(|a, b| a.2.cmp_pos(b.2));
        let for_cache: Vec<_> = raw_rows
            .iter()
            .map(|r| (r.1.clone(), r.3.clone(), r.4, r.5.clone(), r.6, r.7))
            .collect();
        self.remember_work_rows(for_cache)?;
        let mut sel_raw = Vec::new();
        let mut sel_bnd = Vec::new();
        let mut sel_pp = Vec::new();
        let mut sources = Vec::new();
        for (sel, id, pos, _, _, _, _, _) in raw_rows {
            if let Some(Some(c)) = self.items.get(&id) {
                let pair = (c.item.clone(), pos);
                match sel.as_str() {
                    "raw" => sel_raw.push(pair),
                    "boundary" => sel_bnd.push(pair),
                    "pending-prompts" => sel_pp.push(pair),
                    _ => {}
                }
                if !c.hidden {
                    sources.push(c.displayed.clone());
                }
            }
        }
        self.prepared_raw_boundary = Some(sel_raw);
        self.prepared_boundary = Some(sel_bnd);
        self.prepared_pending_prompts = Some(sel_pp);

        // hydrate dependencies up to depth 2
        for _ in 0..2 {
            let mut missing = Vec::new();
            let mut seen_m = HashSet::new();
            for s in &sources {
                let mut probe = Vec::new();
                if let Some(tid) = s["turnScope"]["turnItemId"].as_str() {
                    probe.push(tid.to_owned());
                }
                if let Some(uid) = read_turn(&s["body"]).and_then(|t| t["userItemId"].as_str()) {
                    probe.push(uid.to_owned());
                }
                for p in probe {
                    if !self.items.contains_key(&p) && seen_m.insert(p.clone()) {
                        missing.push(p);
                    }
                }
            }
            if missing.is_empty() {
                break;
            }
            let mjson = serde_json::to_string(&missing).unwrap_or_else(|_| "[]".to_owned());
            let mut rel_stmt = self.conn.prepare_cached(
                "SELECT wanted.value AS item_id, item.payload_json, item.wire_version, item.wire_json,
                   COALESCE(item.hidden,0), COALESCE(item.execution_owner, item.owner_fence, 0) AS fence
                 FROM json_each(?) wanted LEFT JOIN journal_items item
                   ON item.session_id=? AND item.epoch=? AND item.item_id=wanted.value",
            )?;
            let mut rel_rows = rel_stmt.query(params![mjson, self.session, self.epoch])?;
            let mut fetched = Vec::new();
            while let Some(r) = rel_rows.next()? {
                fetched.push((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<i64>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, i64>(4)? != 0,
                    r.get::<_, i64>(5)?,
                ));
            }
            self.remember_work_rows(fetched)?;
        }

        let unset = query_unsettled_submissions(self.conn, self.session, self.epoch, false)?;
        let recov: Vec<Value> = unset
            .iter()
            .filter(|s| {
                s["dispatchState"].as_str() == Some("pending")
                    || s["recovered"].as_bool() != Some(true)
            })
            .cloned()
            .collect();
        for s in &unset {
            if let Some(cid) = s["clientMessageId"].as_str() {
                self.submissions.insert(cid.to_owned(), Some(s.clone()));
            }
        }
        self.unsettled = Some(unset);
        self.recoverable = Some(recov);
        Ok(())
    }

    fn recoverable_submissions(&mut self) -> Result<Vec<Value>, ReadError> {
        if let Some(ref r) = self.recoverable {
            return Ok(r.clone());
        }
        let r = query_recoverable_submissions(self.conn, self.session, self.epoch)?;
        self.recoverable = Some(r.clone());
        Ok(r)
    }

    fn unsettled_submissions(&mut self) -> Result<Vec<Value>, ReadError> {
        if let Some(ref u) = self.unsettled {
            return Ok(u.clone());
        }
        let u = query_unsettled_submissions(self.conn, self.session, self.epoch, false)?;
        self.unsettled = Some(u.clone());
        Ok(u)
    }

    fn entered_submissions(&mut self) -> Result<Vec<Value>, ReadError> {
        Ok(self
            .unsettled_submissions()?
            .into_iter()
            .filter(|s| !is_queued_submission(s))
            .collect())
    }

    fn sending_submissions(&mut self) -> Result<Vec<Value>, ReadError> {
        Ok(self
            .unsettled_submissions()?
            .into_iter()
            .filter(|s| s["dispatchState"].as_str() == Some("pending"))
            .collect())
    }

    fn first_queued_input(&mut self) -> Result<Option<Value>, ReadError> {
        if self.unsettled.is_some() {
            return Ok(self
                .sending_submissions()?
                .into_iter()
                .find(is_queued_submission));
        }
        let row: Option<String> = self
            .conn
            .query_row(
                "SELECT payload_json FROM journal_submission_attempts
                 WHERE session_id=? AND epoch=? AND current=1 AND queued=1
                   AND (dispatch_state='pending' OR (dispatch_state='unknown' AND recovered=0))
                 ORDER BY ordinal LIMIT 1",
                params![self.session, self.epoch],
                |r| r.get(0),
            )
            .optional()?;
        row.map(|r| parse_json_str(&r)).transpose()
    }

    fn submission(&mut self, id: &str) -> Result<Option<Value>, ReadError> {
        if let Some(s) = self.submissions.get(id) {
            return Ok(s.clone());
        }
        let s = query_submission_by_id(self.conn, self.session, self.epoch, id)?;
        self.submissions.insert(id.to_owned(), s.clone());
        Ok(s)
    }

    fn input_ordinal(&mut self, id: &str) -> Result<Option<i64>, ReadError> {
        if let Some(o) = self.ordinals.get(id) {
            return Ok(*o);
        }
        let o: Option<i64> = self
            .conn
            .query_row(
                "SELECT ordinal FROM journal_submission_attempts WHERE session_id=? AND epoch=? AND message_id=? AND current=1",
                params![self.session, self.epoch, id],
                |r| r.get(0),
            )
            .optional()?;
        self.ordinals.insert(id.to_owned(), o);
        Ok(o)
    }

    fn input_for_item(&mut self, item_id: &str) -> Result<Option<Value>, ReadError> {
        let row: Option<String> = self
            .conn
            .query_row(
                "SELECT payload_json FROM journal_submission_attempts
                 WHERE session_id=? AND epoch=? AND item_id=? AND current=1",
                params![self.session, self.epoch, item_id],
                |r| r.get(0),
            )
            .optional()?;
        row.map(|r| parse_json_str(&r)).transpose()
    }

    fn steer_input(&self, turn_item_id: &str) -> Result<Option<Value>, ReadError> {
        let row: Option<String> = self
            .conn
            .query_row(
                "SELECT payload_json FROM journal_submission_attempts INDEXED BY journal_submission_steer
                 WHERE session_id=? AND epoch=? AND current=1 AND steer_turn_item_id=?
                 ORDER BY accepted_sequence DESC, ordinal DESC LIMIT 1",
                params![self.session, self.epoch, turn_item_id],
                |r| r.get(0),
            )
            .optional()?;
        row.map(|r| parse_json_str(&r)).transpose()
    }

    fn running_turn(&mut self) -> Result<Option<(Value, String)>, ReadError> {
        let items = self.select_boundary(true)?;
        let Some((item, _)) = items.into_iter().next() else {
            return Ok(None);
        };
        if let Some(turn) = read_turn(&item["body"]) {
            if turn["state"].as_str() == Some("running") {
                let tid = turn["turnId"].as_str().unwrap_or("").to_owned();
                return Ok(Some((item, tid)));
            }
        }
        Ok(None)
    }

    fn command_floor(&mut self) -> Result<i64, ReadError> {
        if let Some(wf) = self.work_floor {
            return Ok(wf);
        }
        let clears = self.select_clear()?;
        Ok(clears
            .first()
            .and_then(|(it, _)| it["sequence"].as_i64())
            .unwrap_or(0))
    }

    fn context_floor(&self) -> Result<i64, ReadError> {
        if let Some(rwf) = self.raw_work_floor {
            return Ok(rwf);
        }
        let seq: Option<i64> = self
            .conn
            .query_row(
                "SELECT sequence FROM journal_items WHERE session_id=? AND epoch=? AND context_clear=1
                 ORDER BY sequence DESC LIMIT 1",
                params![self.session, self.epoch],
                |r| r.get(0),
            )
            .optional()?;
        Ok(seq.unwrap_or(0))
    }

    fn select_boundary(&mut self, raw: bool) -> Result<Vec<(Value, Pos)>, ReadError> {
        if raw {
            if let Some(ref b) = self.prepared_raw_boundary {
                return Ok(b.clone());
            }
            let res = self.select_items(true, &["turn_marker=1"], &[], "", false, true, None)?;
            self.prepared_raw_boundary = Some(res.clone());
            return Ok(res);
        }
        if let Some(ref b) = self.prepared_boundary {
            return Ok(b.clone());
        }
        let res = self.select_items(false, &["turn_marker=1"], &[], "", false, true, None)?;
        self.prepared_boundary = Some(res.clone());
        Ok(res)
    }

    fn select_clear(&mut self) -> Result<Vec<(Value, Pos)>, ReadError> {
        self.select_items(false, &["context_clear=1"], &[], "", false, true, None)
    }

    fn select_pending_prompts(
        &mut self,
        floor: Option<i64>,
    ) -> Result<Vec<(Value, Pos)>, ReadError> {
        if floor.is_none() {
            if let Some(ref p) = self.prepared_pending_prompts {
                return Ok(p.clone());
            }
        }
        let mut preds =
            vec!["kind IN ('approval','question') AND lifecycle_state='pending'".to_owned()];
        let mut p = Vec::new();
        if let Some(f) = floor.filter(|&x| x != 0) {
            preds.push("sequence>?".to_owned());
            p.push(f.into());
        }
        let pred_refs: Vec<&str> = preds.iter().map(String::as_str).collect();
        self.select_items(false, &pred_refs, &p, "", true, false, None)
    }

    #[allow(clippy::too_many_arguments)]
    fn select_items(
        &mut self,
        raw: bool,
        extra_preds: &[&str],
        extra_params: &[rusqlite::types::Value],
        indexed_by: &str,
        ascending: bool,
        single: bool,
        max_rows: Option<usize>,
    ) -> Result<Vec<(Value, Pos)>, ReadError> {
        let mut stream = ItemStream {
            raw,
            single,
            max_rows,
            ..self.item_stream(extra_preds, extra_params, indexed_by, ascending)
        };
        let mut out = Vec::new();
        while let Some(row) = stream.next(self)? {
            out.push(row);
        }
        Ok(out)
    }

    fn item_stream(
        &self,
        extra_preds: &[&str],
        extra_params: &[rusqlite::types::Value],
        indexed_by: &str,
        ascending: bool,
    ) -> ItemStream {
        ItemStream {
            raw: false,
            preds: extra_preds.iter().map(|p| (*p).to_owned()).collect(),
            params: extra_params.to_vec(),
            indexed_by: indexed_by.to_owned(),
            ascending,
            single: false,
            max_rows: None,
            limit: PAGE,
            fetched: 0,
            after: None,
            buffered: VecDeque::new(),
            done: false,
        }
    }

    fn status_inputs(&mut self, after_stop: Option<i64>) -> Result<Vec<Value>, ReadError> {
        if let Some(existing) = self.seeds.get(&after_stop) {
            return Ok(existing.clone());
        }
        let inputs = if after_stop.is_none() {
            let mut entries: HashMap<String, (Value, i64)> = HashMap::new();
            for candidate in self.recoverable_submissions()? {
                let pending = candidate["dispatchState"].as_str() == Some("pending");
                let restarted =
                    candidate["reason"].as_str() == Some("host_restarted_before_acknowledgement");
                if pending || !restarted {
                    if let Some(cid) = candidate["clientMessageId"].as_str() {
                        let ord = self.input_ordinal(cid)?.unwrap_or(0);
                        entries.insert(cid.to_owned(), (candidate, ord));
                    }
                }
            }
            for sql in [
                "SELECT payload_json, ordinal FROM journal_submission_attempts
                 WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state='accepted'
                 ORDER BY submitted_at DESC, ordinal DESC, message_id DESC LIMIT 1",
                "SELECT payload_json, ordinal FROM journal_submission_attempts
                 WHERE session_id=? AND epoch=? AND current=1 AND request_failure=1
                 ORDER BY accepted_sequence DESC, ordinal DESC, message_id DESC LIMIT 1",
            ] {
                if let Some((pj, ord)) = self
                    .conn
                    .query_row(sql, params![self.session, self.epoch], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
                    })
                    .optional()?
                {
                    let sub = parse_json_str(&pj)?;
                    if let Some(cid) = sub["clientMessageId"].as_str() {
                        entries.insert(cid.to_owned(), (sub, ord));
                    }
                }
            }
            let mut list: Vec<(Value, i64)> = entries.into_values().collect();
            list.sort_by(|a, b| {
                a.0["submittedAt"]
                    .as_i64()
                    .unwrap_or(0)
                    .cmp(&b.0["submittedAt"].as_i64().unwrap_or(0))
                    .then_with(|| a.1.cmp(&b.1))
            });
            for (s, o) in &list {
                if let Some(cid) = s["clientMessageId"].as_str() {
                    self.ordinals.insert(cid.to_owned(), Some(*o));
                }
            }
            list.into_iter().map(|(s, _)| s).collect()
        } else {
            let base = self.status_inputs(None)?;
            let seq = after_stop.unwrap_or(0);
            let succ = self.status_input_after(seq)?;
            match succ {
                Some((s, ord))
                    if !base
                        .iter()
                        .any(|b| b["clientMessageId"] == s["clientMessageId"]) =>
                {
                    if let Some(cid) = s["clientMessageId"].as_str() {
                        self.ordinals.insert(cid.to_owned(), Some(ord));
                    }
                    let mut combined = base;
                    combined.push(s);
                    let mut keyed = Vec::with_capacity(combined.len());
                    for item in combined {
                        let cid = item["clientMessageId"].as_str().unwrap_or("");
                        let o = self.input_ordinal(cid)?.unwrap_or(MAX_SAFE_INT);
                        keyed.push((item, o));
                    }
                    keyed.sort_by(|a, b| {
                        a.0["submittedAt"]
                            .as_i64()
                            .unwrap_or(0)
                            .cmp(&b.0["submittedAt"].as_i64().unwrap_or(0))
                            .then_with(|| a.1.cmp(&b.1))
                    });
                    keyed.into_iter().map(|(s, _)| s).collect()
                }
                _ => base,
            }
        };
        self.seeds.insert(after_stop, inputs.clone());
        Ok(inputs)
    }

    fn status_input_after(&mut self, sequence: i64) -> Result<Option<(Value, i64)>, ReadError> {
        let mut after: Option<(i64, i64)> = None;
        let mut winner: Option<(String, i64, i64)> = None;
        loop {
            let after_sql = if after.is_some() {
                "AND (accepted_sequence, ordinal) > (?, ?)"
            } else {
                ""
            };
            let sql = format!(
                "SELECT message_id, accepted_sequence, ordinal FROM journal_submission_attempts
                 WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state<>'rejected'
                   AND accepted_sequence IS NOT NULL AND accepted_sequence>? {after_sql}
                 ORDER BY accepted_sequence, ordinal LIMIT ?"
            );
            let mut p: Vec<rusqlite::types::Value> = vec![
                self.session.to_owned().into(),
                self.epoch.to_owned().into(),
                sequence.into(),
            ];
            if let Some((a, b)) = after {
                p.push(a.into());
                p.push(b.into());
            }
            p.push((PAGE as i64).into());
            let mut batch = Vec::new();
            {
                let mut stmt = self.conn.prepare_cached(&sql)?;
                let mut rows = stmt.query(rusqlite::params_from_iter(p))?;
                while let Some(r) = rows.next()? {
                    batch.push((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                    ));
                }
            }
            for (id, pos, ord) in &batch {
                if winner.as_ref().is_some_and(|w| *pos != w.1) {
                    break;
                }
                if winner
                    .as_ref()
                    .is_none_or(|w| compare_item_ids(id, &w.0).is_lt())
                {
                    winner = Some((id.clone(), *pos, *ord));
                }
            }
            let last = batch.last().cloned();
            if batch.len() < PAGE
                || last
                    .as_ref()
                    .is_none_or(|l| Some(l.1) != winner.as_ref().map(|w| w.1))
            {
                break;
            }
            after = last.map(|l| (l.1, l.2));
        }
        match winner {
            Some((id, _, ord)) => match self.submission(&id)? {
                Some(sub) => Ok(Some((sub, ord))),
                None => Ok(None),
            },
            None => Ok(None),
        }
    }

    fn failed_items(&mut self, floor: i64) -> Result<ItemStream, ReadError> {
        let mut cands: Vec<(String, Pos)> = Vec::new();
        for missing_seq in [true, false] {
            let mut after: Option<Vec<rusqlite::types::Value>> = None;
            loop {
                let cols = if missing_seq {
                    "s.ordinal, s.message_id"
                } else {
                    "s.accepted_sequence, s.ordinal, s.message_id"
                };
                let after_sql = if let Some(ref a) = after {
                    let ph: Vec<&str> = a.iter().map(|_| "?").collect();
                    format!("AND ({cols})>({})", ph.join(","))
                } else {
                    String::new()
                };
                let null_sql = if missing_seq { "NULL" } else { "NOT NULL" };
                let sql = format!(
                    "SELECT s.message_id, s.accepted_sequence, s.ordinal AS input_ordinal,
                       i.item_id, i.sequence, i.sequence_index, i.ordinal
                     FROM journal_submission_attempts s LEFT JOIN journal_items i
                       ON i.session_id=s.session_id AND i.epoch=s.epoch AND i.item_id=s.item_id AND i.hidden=0 AND i.root=1
                     WHERE s.session_id=? AND s.epoch=? AND s.current=1 AND s.request_failure=1
                       AND s.accepted_sequence IS {null_sql} {after_sql}
                     ORDER BY {cols} LIMIT ?"
                );
                let mut p: Vec<rusqlite::types::Value> =
                    vec![self.session.to_owned().into(), self.epoch.to_owned().into()];
                if let Some(ref a) = after {
                    p.extend(a.iter().cloned());
                }
                p.push((PAGE as i64).into());
                let mut rows_vec = Vec::new();
                {
                    let mut stmt = self.conn.prepare_cached(&sql)?;
                    let mut rows = stmt.query(rusqlite::params_from_iter(p))?;
                    while let Some(r) = rows.next()? {
                        rows_vec.push((
                            r.get::<_, String>(0)?,
                            r.get::<_, Option<i64>>(1)?,
                            r.get::<_, i64>(2)?,
                            r.get::<_, Option<String>>(3)?,
                            r.get::<_, Option<i64>>(4)?,
                            r.get::<_, Option<i64>>(5)?,
                            r.get::<_, Option<i64>>(6)?,
                        ));
                    }
                }
                let count = rows_vec.len();
                for (_, acc, _, iid_opt, seq, si, ord) in &rows_vec {
                    if let (Some(iid), Some(s), Some(sidx), Some(o)) = (iid_opt, seq, si, ord) {
                        if floor == 0 || (acc.unwrap_or(0) > floor && *s > floor) {
                            cands.push((
                                iid.clone(),
                                Pos {
                                    sequence: *s,
                                    sequence_index: *sidx,
                                    ordinal: *o,
                                },
                            ));
                        }
                    }
                }
                if count < PAGE {
                    break;
                }
                let last = rows_vec.last().unwrap();
                let mut next_a = Vec::new();
                if !missing_seq {
                    next_a.push(last.1.unwrap_or(0).into());
                }
                next_a.push(last.2.into());
                next_a.push(last.0.clone().into());
                after = Some(next_a);
            }
        }
        cands.sort_by(|a, b| b.1.cmp_pos(a.1));
        Ok(ItemStream {
            buffered: cands.into(),
            done: true,
            ..self.item_stream(&[], &[], "", false)
        })
    }

    fn has_request_item(&self) -> Result<bool, ReadError> {
        for pred in ["turn_id IS NOT NULL", "message_role='assistant'"] {
            let sql = format!(
                "SELECT 1 FROM journal_items WHERE session_id=? AND epoch=? AND hidden=0 AND {pred} LIMIT 1"
            );
            if self
                .conn
                .query_row(&sql, params![self.session, self.epoch], |_| Ok(()))
                .optional()?
                .is_some()
            {
                return Ok(true);
            }
        }
        let mut after = -1i64;
        let mut stmt = self.conn.prepare_cached(
            "SELECT i.ordinal, EXISTS(SELECT 1 FROM journal_submission_attempts s WHERE s.session_id=i.session_id
               AND s.epoch=i.epoch AND s.current=1 AND s.item_id=i.item_id) AS submitted
             FROM journal_items i WHERE i.session_id=? AND i.epoch=? AND i.hidden=0
               AND i.kind='message' AND i.message_role='user' AND i.ordinal>?
             ORDER BY i.ordinal LIMIT ?",
        )?;
        loop {
            let mut rows = stmt.query(params![self.session, self.epoch, after, PAGE as i64])?;
            let mut count = 0usize;
            while let Some(r) = rows.next()? {
                after = r.get(0)?;
                let submitted = r.get::<_, i64>(1)?;
                count += 1;
                if submitted == 0 {
                    return Ok(true);
                }
            }
            if count < PAGE {
                return Ok(false);
            }
        }
    }
}

// ---------- WorkPolicy ----------

fn is_historical_timeline_item(
    ctx: &mut StatusContext<'_>,
    item: &Value,
) -> Result<bool, ReadError> {
    let turn_item = if read_turn(&item["body"]).is_some() {
        Some(item.clone())
    } else if item["turnScope"]["kind"].as_str() == Some("turn") {
        if let Some(tid) = item["turnScope"]["turnItemId"].as_str() {
            ctx.displayed(tid)?
        } else {
            None
        }
    } else {
        None
    };
    let Some(ti) = turn_item else {
        return Ok(false);
    };
    let Some(turn) = read_turn(&ti["body"]) else {
        return Ok(false);
    };
    let Some(uid) = turn.get("userItemId").and_then(Value::as_str) else {
        return Ok(false);
    };
    let tid_str = ti["itemId"].as_str().unwrap_or("");
    let Some(ParsedItemKey::Legacy {
        agent,
        session_id,
        record_id,
    }) = parse_item_key(tid_str)
    else {
        return Ok(false);
    };
    if !matches!(agent.as_str(), "grok" | "opencode" | "opencode2") {
        return Ok(false);
    }
    let turn_id = turn["turnId"].as_str().unwrap_or("");
    if record_id != format!("turn-lifecycle:{turn_id}") {
        return Ok(false);
    }
    let Some(rest) = turn_id.strip_prefix("p:") else {
        return Ok(false);
    };
    let Some((ns, suffix)) = rest.split_once(':') else {
        return Ok(false);
    };
    if suffix.is_empty() || suffix.contains(':') {
        return Ok(false);
    }
    if uid == tid_str {
        let prefix = format!("p:{ns}:history-followup%3A");
        return Ok(turn_id.starts_with(&prefix) && turn_id.len() > prefix.len());
    }
    let Some(opener) = ctx.displayed(uid)? else {
        return Ok(false);
    };
    let opener_id = opener["itemId"].as_str().unwrap_or("");
    let Some(ParsedItemKey::Legacy {
        agent: o_agent,
        session_id: o_sid,
        record_id: o_rec,
    }) = parse_item_key(opener_id)
    else {
        return Ok(false);
    };
    Ok(opener_id == uid
        && opener["body"]["kind"].as_str() == Some("message")
        && opener["body"]["role"].as_str() == Some("user")
        && opener["turnScope"]["kind"].as_str() == Some("turn")
        && opener["turnScope"]["turnItemId"].as_str() == Some(tid_str)
        && o_agent == agent
        && o_sid == session_id
        && !o_rec.is_empty())
}

struct WorkPolicy {
    live_fence: Option<i64>,
    ended: Option<(i64, bool, Option<String>)>,
    replaced: Option<(i64, bool)>,
    owner_unverifiable: bool,
    released_through_fence: Option<i64>,
    held_sends: Option<HashSet<String>>,
    handing_over: HashSet<String>,
    continuing: HashSet<String>,
    finalizing: HashSet<String>,
    opened_through_epoch: Option<String>,
    opened_through_seq: Option<i64>,
}

impl WorkPolicy {
    fn from_authority(ctx: &mut StatusContext<'_>, auth: &Value) -> Result<Self, ReadError> {
        let record = &auth["record"];
        let fence_from_rec = record.get("currentFence").and_then(Value::as_i64);
        let claim_status = record["ownerObservation"]["claimStatus"].as_str();
        let unreconciled = record["ownerObservation"]["unreconciled"].as_bool() == Some(true);
        let handoff_stage = record["ownerObservation"]["handoffStage"].as_str();
        let child_present = auth.get("child").is_some();
        let child_fence = auth["child"].get("fence").and_then(Value::as_i64);

        let owner_unverifiable = (unreconciled || handoff_stage == Some("recovering"))
            && child_present
            && child_fence != fence_from_rec;
        let ended = if auth["ended"].is_object() {
            Some((
                auth["ended"]["fence"].as_i64().unwrap_or(0),
                auth["ended"]["rootGone"].as_bool() == Some(true),
                auth["ended"]["cause"].as_str().map(str::to_owned),
            ))
        } else {
            None
        };
        let replaced_raw = if auth["replaced"].is_object() {
            Some((
                auth["replaced"]["fence"].as_i64().unwrap_or(0),
                auth["replaced"]["kept"].as_bool() == Some(true),
            ))
        } else {
            None
        };
        let initial_live_fence = if record.is_null() || record["ownerObservation"].is_null() {
            Some(0)
        } else if claim_status == Some("released") {
            None
        } else {
            let replaced_ended = replaced_raw.is_some_and(|(rf, kept)| {
                !kept && fence_from_rec.unwrap_or(0) <= rf && claim_status != Some("conflicted")
            });
            if replaced_ended
                || owner_unverifiable
                || ended
                    .as_ref()
                    .is_some_and(|(ef, rg, _)| *rg && Some(*ef) == fence_from_rec)
            {
                None
            } else {
                Some(fence_from_rec.unwrap_or(0))
            }
        };
        let live_fence = match (initial_live_fence, replaced_raw) {
            (Some(lf), Some((rf, true))) => {
                let running = ctx.running_turn()?;
                let tf = match running {
                    Some((ref it, _)) => it["itemId"]
                        .as_str()
                        .map(|id| ctx.item_fence(id))
                        .transpose()?
                        .flatten(),
                    None => None,
                };
                Some(lf.min(rf).min(tf.unwrap_or(rf)))
            }
            _ => initial_live_fence,
        };
        let replaced = replaced_raw.filter(|(_, kept)| !*kept);
        let released_through_fence = if claim_status == Some("released") {
            Some(fence_from_rec.unwrap_or(0))
        } else {
            None
        };
        let held_sends = auth["child"]["heldSends"].as_array().map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        });
        let str_set = |v: &Value| -> HashSet<String> {
            v.as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default()
        };
        Ok(Self {
            live_fence,
            ended,
            replaced,
            owner_unverifiable,
            released_through_fence,
            held_sends,
            handing_over: str_set(&auth["handingOver"]),
            continuing: str_set(&auth["continuingUnadmitted"]),
            finalizing: str_set(&auth["finalizing"]),
            opened_through_epoch: auth["openedThrough"]["epoch"].as_str().map(str::to_owned),
            opened_through_seq: auth["openedThrough"]["sequence"].as_i64(),
        })
    }

    fn allows_observation(&self) -> bool {
        !self.owner_unverifiable
    }

    fn generation_ended(&self, sub: &Value) -> bool {
        if self.owner_unverifiable {
            return false;
        }
        let fence = sub["fence"].as_i64().unwrap_or(0);
        self.live_fence.is_none_or(|lf| fence < lf)
            || self.replaced.is_some_and(|(rf, _)| fence <= rf)
            || self
                .ended
                .as_ref()
                .is_some_and(|(ef, rg, _)| *rg && fence == *ef)
    }

    fn view_key(&self) -> String {
        let lf = match self.live_fence {
            Some(n) => n.to_string(),
            None => "null".to_owned(),
        };
        if self.owner_unverifiable {
            format!("{lf}:unverifiable")
        } else {
            lf
        }
    }

    fn is_current_item(
        &self,
        ctx: &mut StatusContext<'_>,
        item_id: &str,
    ) -> Result<bool, ReadError> {
        let Some(lf) = self.live_fence else {
            return Ok(false);
        };
        if let Some(it) = ctx.displayed(item_id)? {
            if is_historical_timeline_item(ctx, &it)? {
                return Ok(false);
            }
        }
        let prov = ctx.item_fence(item_id)?;
        Ok(prov.is_none_or(|f| f >= lf))
    }

    fn wrote_before_open(&self, ctx: &StatusContext<'_>, acc_seq: Option<i64>) -> bool {
        let Some(seq) = acc_seq else {
            return false;
        };
        match (&self.opened_through_epoch, self.opened_through_seq) {
            (Some(ep), Some(os)) => ep == ctx.epoch && seq <= os,
            _ => false,
        }
    }

    fn hands_over(&self, ctx: &StatusContext<'_>, sub: &Value) -> bool {
        is_handover_pending(sub) && !self.wrote_before_open(ctx, sub["acceptedSequence"].as_i64())
    }

    fn holds(&self, sub: &Value) -> bool {
        let cid = sub["clientMessageId"].as_str().unwrap_or("");
        match &self.held_sends {
            None => true,
            Some(h) => h.contains(cid) || self.handing_over.contains(cid),
        }
    }

    fn unanswered(&self, ctx: &mut StatusContext<'_>, sub: &Value) -> Result<bool, ReadError> {
        let cid = sub["clientMessageId"].as_str().unwrap_or("");
        if self.continuing.contains(cid) {
            if let Some(found) = ctx.submission(cid)? {
                if found["dispatchState"].as_str() == Some("pending") {
                    return Ok(true);
                }
            }
        }
        if sub["dispatchState"].as_str() == Some("pending") && self.finalizing.contains(cid) {
            return Ok(true);
        }
        Ok(!is_handover_pending(sub)
            && self.live_fence.is_some()
            && is_unanswered_dispatch(sub, self.live_fence))
    }

    fn owes_send(&self, ctx: &mut StatusContext<'_>, sub: &Value) -> Result<bool, ReadError> {
        if is_handover_pending(sub) {
            return Ok(self.hands_over(ctx, sub));
        }
        Ok(self.unanswered(ctx, sub)? && self.holds(sub))
    }

    fn published_submission(
        &self,
        ctx: &mut StatusContext<'_>,
        sub: &Value,
    ) -> Result<Value, ReadError> {
        if self.unanswered(ctx, sub)? && !self.holds(sub) {
            let mut copy = sub.clone();
            copy["dispatchState"] = json!("unknown");
            copy["recovered"] = json!(true);
            if copy.get("reason").is_none_or(Value::is_null) {
                let reason = if self.generation_ended(sub) {
                    DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED
                } else {
                    DISPATCH_DOUBT_WRITE_OUTCOME_UNKNOWN
                };
                copy["reason"] = json!(reason);
            }
            Ok(copy)
        } else {
            Ok(sub.clone())
        }
    }

    fn active_turn(
        &self,
        ctx: &mut StatusContext<'_>,
    ) -> Result<Option<(Value, String)>, ReadError> {
        let Some((it, tid)) = ctx.running_turn()? else {
            return Ok(None);
        };
        let iid = it["itemId"].as_str().unwrap_or("");
        if self.is_current_item(ctx, iid)? {
            Ok(Some((it, tid)))
        } else {
            Ok(None)
        }
    }

    fn owes_any_send(&self, ctx: &mut StatusContext<'_>) -> Result<bool, ReadError> {
        for s in ctx.recoverable_submissions()? {
            if self.owes_send(ctx, &s)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn working(&self, ctx: &mut StatusContext<'_>) -> Result<bool, ReadError> {
        Ok(self.active_turn(ctx)?.is_some() || self.owes_any_send(ctx)?)
    }

    fn died_turn(&self, ctx: &mut StatusContext<'_>) -> Result<Option<(Value, String)>, ReadError> {
        let Some((it, tid)) = ctx.running_turn()? else {
            return Ok(None);
        };
        let iid = it["itemId"].as_str().unwrap_or("");
        if self.is_current_item(ctx, iid)? {
            return Ok(None);
        }
        let Some(fence) = ctx.item_fence(iid)? else {
            return Ok(None);
        };
        let died = self
            .ended
            .as_ref()
            .is_some_and(|(ef, rg, cause)| *rg && cause.as_deref() == Some("exit") && *ef == fence);
        let rep = self.replaced.is_some_and(|(rf, _)| fence <= rf);
        Ok(if died || rep { Some((it, tid)) } else { None })
    }

    fn work_view_key(&self, ctx: &mut StatusContext<'_>) -> Result<String, ReadError> {
        let w = if self.working(ctx)? { 1 } else { 0 };
        let mut parts = Vec::new();
        for s in ctx.recoverable_submissions()? {
            if self.unanswered(ctx, &s)? {
                let cid = s["clientMessageId"].as_str().unwrap_or("");
                let h = if self.holds(&s) { 1 } else { 0 };
                parts.push(format!("{cid}:{h}"));
            }
        }
        Ok(format!("{}|{}|{}", self.view_key(), w, parts.join(",")))
    }

    fn restated_submissions(&self, ctx: &mut StatusContext<'_>) -> Result<Vec<Value>, ReadError> {
        let mut out = Vec::new();
        for s in ctx.recoverable_submissions()? {
            if self.unanswered(ctx, &s)? {
                out.push(self.published_submission(ctx, &s)?);
            }
        }
        Ok(out)
    }

    fn published_latest_turn(
        &self,
        ctx: &mut StatusContext<'_>,
        latest: Value,
    ) -> Result<Value, ReadError> {
        if latest.is_null() {
            return Ok(Value::Null);
        }
        if latest["turn"]["state"].as_str() != Some("running") {
            return Ok(latest);
        }
        let iid = latest["itemId"].as_str().unwrap_or("");
        if self.is_current_item(ctx, iid)? {
            return Ok(latest);
        }
        if let Some((died_it, _)) = self.died_turn(ctx)? {
            if died_it["itemId"].as_str() == Some(iid) {
                let mut copy = latest;
                copy["turn"]["state"] = json!("interrupted");
                return Ok(copy);
            }
        }
        if self.owner_unverifiable {
            let mut copy = latest;
            copy["turn"]["state"] = json!("unverifiable");
            return Ok(copy);
        }
        Ok(Value::Null)
    }
}

// ---------- generation ----------

fn read_generation(
    conn: &Connection,
    session: &str,
    epoch: &str,
    input: &Value,
) -> Result<Value, ReadError> {
    let start_key = input.get("startKey").and_then(Value::as_str);
    let teardown_anchors = input["teardownAnchors"].as_bool() == Some(true);
    let stop_settle = input.get("stopSettle").filter(|v| !v.is_null());
    let exit_scope = input.get("exitScope").filter(|v| v.is_object());

    let mut selected: HashMap<String, (Value, i64, Option<i64>)> = HashMap::new();
    let include = |sel: &mut HashMap<String, (Value, i64, Option<i64>)>,
                   pj: &str,
                   ord: i64,
                   fence: Option<i64>|
     -> Result<Value, ReadError> {
        let item =
            hydrate_stored_item_value(conn, session, epoch, parse_json_str(pj)?, None, None)?;
        let iid = item["itemId"].as_str().unwrap_or("").to_owned();
        sel.insert(iid, (item.clone(), ord, fence));
        Ok(item)
    };
    let point = |sel: &mut HashMap<String, (Value, i64, Option<i64>)>,
                 key: &str|
     -> Result<Option<Value>, ReadError> {
        if let Some((it, _, _)) = sel.get(key) {
            return Ok(Some(it.clone()));
        }
        let row = conn
            .query_row(
                "SELECT payload_json, ordinal, COALESCE(execution_owner, owner_fence) AS fence
                 FROM journal_items WHERE session_id=? AND epoch=? AND hidden=0 AND item_id=COALESCE(
                   (SELECT item_id FROM journal_item_aliases WHERE session_id=? AND epoch=? AND provider_item_id=?), ?)",
                params![session, epoch, session, epoch, key, key],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, Option<i64>>(2)?)),
            )
            .optional()?;
        match row {
            Some((pj, ord, fence)) => Ok(Some(include(sel, &pj, ord, fence)?)),
            None => Ok(None),
        }
    };

    for (idx, pred) in [
        (
            "journal_items_unsettled",
            "hidden=0 AND (lifecycle_state IN ('running','pending') OR live_work=1)",
        ),
        (
            "journal_items_unverifiable_turn",
            "hidden=0 AND kind IN ('turn','status') AND lifecycle_state='unverifiable'",
        ),
        (
            "journal_items_unverified_end",
            "hidden=0 AND unverified_end=1",
        ),
    ] {
        let mut after: Option<(i64, String)> = None;
        loop {
            let after_sql = if after.is_some() {
                "AND (ordinal, item_id) > (?, ?)"
            } else {
                ""
            };
            let sql = format!(
                "SELECT payload_json, ordinal, item_id, COALESCE(execution_owner, owner_fence) AS fence
                 FROM journal_items INDEXED BY {idx} WHERE session_id=? AND epoch=? AND {pred} {after_sql}
                 ORDER BY ordinal, item_id LIMIT 128"
            );
            let mut p: Vec<rusqlite::types::Value> =
                vec![session.to_owned().into(), epoch.to_owned().into()];
            if let Some((ord, ref iid)) = after {
                p.push(ord.into());
                p.push(iid.clone().into());
            }
            let mut batch = Vec::new();
            {
                let mut stmt = conn.prepare_cached(&sql)?;
                let mut rows = stmt.query(rusqlite::params_from_iter(p))?;
                while let Some(r) = rows.next()? {
                    batch.push((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<i64>>(3)?,
                    ));
                }
            }
            let len = batch.len();
            let last = batch.last().map(|r| (r.1, r.2.clone()));
            for (pj, ord, _, fence) in batch {
                include(&mut selected, &pj, ord, fence)?;
            }
            if len < 128 {
                break;
            }
            after = last;
        }
    }

    let initial_items: Vec<Value> = selected.values().map(|v| v.0.clone()).collect();
    for item in initial_items {
        let mut turns = vec![item.clone()];
        if item["turnScope"]["kind"].as_str() == Some("turn") {
            if let Some(tid) = item["turnScope"]["turnItemId"].as_str() {
                if let Some(parent) = point(&mut selected, tid)? {
                    turns.push(parent);
                }
            }
        }
        for ti in turns {
            if let Some(uid) = read_turn(&ti["body"]).and_then(|t| t["userItemId"].as_str()) {
                point(&mut selected, uid)?;
            }
        }
    }

    if let Some(es) = exit_scope {
        let completed_at = req_i64(es, "completedAt")?;
        let owner_fence = req_i64(es, "ownerFence")?;
        let mut after: Option<(i64, i64, i64, String)> = None;
        let mut found = false;
        loop {
            let after_sql = if after.is_some() {
                "AND (sequence, sequence_index, ordinal, item_id) < (?, ?, ?, ?)"
            } else {
                ""
            };
            let sql = format!(
                "SELECT payload_json, ordinal, item_id, sequence, sequence_index, COALESCE(execution_owner, owner_fence) AS fence
                 FROM journal_items INDEXED BY journal_items_interrupted_root
                 WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind IN ('turn','status')
                   AND lifecycle_state='interrupted' AND turn_completed_at IS NOT NULL AND turn_completed_at=? {after_sql}
                 ORDER BY sequence DESC, sequence_index DESC, ordinal DESC, item_id DESC LIMIT 128"
            );
            let mut p: Vec<rusqlite::types::Value> = vec![
                session.to_owned().into(),
                epoch.to_owned().into(),
                completed_at.into(),
            ];
            if let Some((a, b, c, ref d)) = after {
                p.push(a.into());
                p.push(b.into());
                p.push(c.into());
                p.push(d.clone().into());
            }
            let mut batch = Vec::new();
            {
                let mut stmt = conn.prepare_cached(&sql)?;
                let mut rows = stmt.query(rusqlite::params_from_iter(p))?;
                while let Some(r) = rows.next()? {
                    batch.push((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, Option<i64>>(5)?,
                    ));
                }
            }
            let len = batch.len();
            let last = batch.last().map(|r| (r.3, r.4, r.1, r.2.clone()));
            for (pj, ord, _, _, _, fence) in batch {
                if fence.is_some_and(|f| f < owner_fence) {
                    continue;
                }
                let item = include(&mut selected, &pj, ord, fence)?;
                if let Some(uid) = read_turn(&item["body"]).and_then(|t| t["userItemId"].as_str()) {
                    point(&mut selected, uid)?;
                }
                let mut tmp_ctx = StatusContext::new(conn, session, epoch, None)?;
                if !is_historical_timeline_item(&mut tmp_ctx, &item)? {
                    found = true;
                    break;
                }
            }
            if found || len < 128 {
                break;
            }
            after = last;
        }
    }

    if let Some(sk) = start_key {
        let raw_id = format!("start-failure:{sk}");
        let encoded_id = crate::journal_item::encode_uri_component(
            &crate::journal_item::bound_journal_key_component(&raw_id),
        );
        let key = format!("orca:{encoded_id}");
        point(&mut selected, &key)?;
    }

    let mut items_map: HashMap<String, (Value, Option<i64>)> = selected
        .into_iter()
        .map(|(k, (it, _, fence))| (k, (it, fence)))
        .collect();

    if teardown_anchors {
        let anchor: Option<String> = conn
            .query_row(
                "SELECT payload_json FROM journal_items INDEXED BY journal_items_teardown_turn
                 WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND turn_id IS NOT NULL AND queue_command_turn=0
                 ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1",
                params![session, epoch],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(pj) = anchor {
            let item =
                hydrate_stored_item_value(conn, session, epoch, parse_json_str(&pj)?, None, None)?;
            let iid = item["itemId"].as_str().unwrap_or("").to_owned();
            if let Some(uid) = read_turn(&item["body"])
                .and_then(|t| t["userItemId"].as_str())
                .map(str::to_owned)
            {
                if let Some(opj) = conn
                    .query_row(
                        "SELECT payload_json FROM journal_items
                         WHERE session_id=? AND epoch=? AND hidden=0 AND item_id=COALESCE(
                           (SELECT item_id FROM journal_item_aliases WHERE session_id=? AND epoch=? AND provider_item_id=?), ?)",
                        params![session, epoch, session, epoch, uid, uid],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()?
                {
                    let uitem = hydrate_stored_item_value(conn, session, epoch, parse_json_str(&opj)?, None, None)?;
                    let uiid = uitem["itemId"].as_str().unwrap_or("").to_owned();
                    items_map.entry(uiid).or_insert((uitem, None));
                }
            }
            items_map.insert(iid, (item, None));
        }
        let user_raw: Option<String> = conn
            .query_row(
                "SELECT payload_json FROM journal_items INDEXED BY journal_items_status_prompt
                 WHERE session_id=? AND epoch=? AND hidden=0 AND prompt=1
                 ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1",
                params![session, epoch],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(pj) = user_raw {
            let uitem =
                hydrate_stored_item_value(conn, session, epoch, parse_json_str(&pj)?, None, None)?;
            let uiid = uitem["itemId"].as_str().unwrap_or("").to_owned();
            items_map.insert(uiid, (uitem, None));
        }
    }

    if let Some(id_arr) = input.get("itemIds").and_then(Value::as_array) {
        let mut stmt = conn.prepare_cached(
            "SELECT payload_json FROM journal_items WHERE session_id=? AND epoch=? AND hidden=0 AND item_id=?",
        )?;
        for v in id_arr {
            if let Some(iid) = v.as_str() {
                if let Some(pj) = stmt
                    .query_row(params![session, epoch, iid], |r| r.get::<_, String>(0))
                    .optional()?
                {
                    let item = hydrate_stored_item_value(
                        conn,
                        session,
                        epoch,
                        parse_json_str(&pj)?,
                        None,
                        None,
                    )?;
                    let key = item["itemId"].as_str().unwrap_or("").to_owned();
                    let prev_f = items_map.get(&key).and_then(|p| p.1);
                    items_map.insert(key, (item, prev_f));
                }
            }
        }
    }

    // Read fence for any teardown/itemIds entries lazily via lookup
    let mut keys: Vec<String> = items_map.keys().cloned().collect();
    keys.sort_by(|a, b| {
        let ia = &items_map[a].0;
        let ib = &items_map[b].0;
        ia["sequence"]
            .as_i64()
            .unwrap_or(0)
            .cmp(&ib["sequence"].as_i64().unwrap_or(0))
            .then_with(|| {
                ia["sequenceIndex"]
                    .as_i64()
                    .unwrap_or(0)
                    .cmp(&ib["sequenceIndex"].as_i64().unwrap_or(0))
            })
            .then_with(|| compare_item_ids(a, b))
    });
    let items: Vec<Value> = keys.iter().map(|k| items_map[k].0.clone()).collect();
    let mut fence_stmt = conn.prepare_cached(
        "SELECT COALESCE(execution_owner, owner_fence) FROM journal_items
         WHERE session_id=? AND epoch=? AND hidden=0 AND item_id=?",
    )?;
    let mut item_fences = Vec::with_capacity(keys.len());
    for k in &keys {
        let f = match items_map[k].1 {
            Some(f) => Some(f),
            None => fence_stmt
                .query_row(params![session, epoch, k], |r| r.get::<_, Option<i64>>(0))
                .optional()?
                .flatten(),
        };
        item_fences.push(json!([k, f]));
    }

    let submissions = query_unsettled_submissions(conn, session, epoch, false)?
        .into_iter()
        .filter(|s| {
            s["dispatchState"].as_str() == Some("pending") || s["recovered"].as_bool() != Some(true)
        })
        .collect::<Vec<_>>();
    let stop = domain_latest_stop(conn, session, epoch, stop_settle)?;
    let cursor = crate::point_items::context_head(conn, session, epoch)?;
    Ok(json!({
        "kind": "generation",
        "generation": {
            "cursor": cursor,
            "items": items,
            "submissions": submissions,
            "itemFences": item_fences,
            "stop": stop,
        }
    }))
}

fn domain_latest_stop(
    conn: &Connection,
    session: &str,
    epoch: &str,
    stop_settle: Option<&Value>,
) -> Result<Value, ReadError> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT queue_latest_stop_json FROM journal_chat_state WHERE session_id=? AND epoch=?",
            params![session, epoch],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    let Some(s) = raw else { return Ok(Value::Null) };
    let mut val = parse_json_str(&s)?;
    if let Some(obj) = val.as_object_mut() {
        obj.remove("settle");
        if let Some(ss) = stop_settle {
            if ss["sequence"] == obj.get("sequence").cloned().unwrap_or(Value::Null) {
                obj.insert("settle".to_owned(), ss["settle"].clone());
            }
        }
    }
    Ok(val)
}

fn stop_is_a_persons(reason: Option<&str>) -> bool {
    matches!(reason, Some("user-stop" | "user-close"))
}

fn domain_stop_decides_turn(stop: &Value, turn_id: Option<&str>, ended_at: Option<f64>) -> bool {
    let Some(obj) = stop.as_object() else {
        return false;
    };
    let reason = obj.get("event").and_then(|e| e["reason"].as_str());
    if !stop_is_a_persons(reason) {
        return false;
    }
    let Some(tid) = turn_id else {
        return obj["settle"]["settling"].as_bool() == Some(true);
    };
    let settles = obj["settle"]["settling"].as_bool() == Some(true)
        || obj["settle"]["turnId"].as_str() == Some(tid)
        || obj["event"]["turnId"].as_str() == Some(tid);
    let stop_at = obj["event"]["at"].as_f64().unwrap_or(0.0);
    settles && ended_at.is_none_or(|ea| ea >= stop_at)
}

// ---------- request-failure & running-request ----------

fn read_request_failure(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    let req_kind = req_str(op, "requestKind")?;
    let id = req_str(op, "id")?;
    let mut items = Vec::new();
    let mut submissions = Vec::new();
    if req_kind == "refused-send" {
        if let Some(pj) = conn
            .query_row(
                "SELECT payload_json FROM journal_submission_attempts WHERE session_id=? AND epoch=? AND current=1 AND item_id=?",
                params![session, epoch, id],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            submissions.push(parse_json_str(&pj)?);
        }
    } else if let Some((pj, seq, si, ord)) = conn
        .query_row(
            "SELECT payload_json, sequence, sequence_index, ordinal FROM journal_items
             WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0 AND root=1 AND turn_id IS NOT NULL",
            params![session, epoch, id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?)),
        )
        .optional()?
    {
        items.push(hydrate_stored_item_value(conn, session, epoch, parse_json_str(&pj)?, None, None)?);
        let next = conn
            .query_row(
                "SELECT sequence, sequence_index, ordinal FROM journal_items INDEXED BY journal_items_root_position
                 WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND turn_id IS NOT NULL
                   AND (sequence, sequence_index, ordinal) > (?, ?, ?)
                 ORDER BY sequence, sequence_index, ordinal LIMIT 1",
                params![session, epoch, seq, si, ord],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)),
            )
            .optional()?;
        let err_pred = "kind='status' AND CASE WHEN json_extract(payload_json,'$.body.failure') IS NOT NULL
          THEN json_extract(payload_json,'$.body.failure.kind')<>'providerRetrying'
          ELSE json_extract(payload_json,'$.body.tone')='error' END";
        let scoped_sql = format!(
            "SELECT payload_json, sequence, sequence_index, ordinal FROM journal_items INDEXED BY journal_items_stop_turn
             WHERE session_id=? AND epoch=? AND hidden=0 AND turn_item_id=? AND turn_scope_kind='turn' AND root=1 AND {err_pred}
             ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1"
        );
        let scoped = conn
            .query_row(&scoped_sql, params![session, epoch, id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?))
            })
            .optional()?;
        let next_cond = if next.is_some() {
            "AND (sequence, sequence_index, ordinal) < (?, ?, ?)"
        } else {
            ""
        };
        let legacy_sql = format!(
            "SELECT payload_json, sequence, sequence_index, ordinal FROM journal_items INDEXED BY journal_items_root_position
             WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND turn_scope_kind IS NULL AND {err_pred}
               AND (sequence, sequence_index, ordinal) > (?, ?, ?) {next_cond}
             ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1"
        );
        let mut lp: Vec<rusqlite::types::Value> = vec![
            session.to_owned().into(),
            epoch.to_owned().into(),
            seq.into(),
            si.into(),
            ord.into(),
        ];
        if let Some((ns, nsi, no)) = next {
            lp.push(ns.into());
            lp.push(nsi.into());
            lp.push(no.into());
        }
        let legacy = conn
            .prepare_cached(&legacy_sql)?
            .query_row(rusqlite::params_from_iter(lp), |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?))
            })
            .optional()?;
        let last = [scoped, legacy]
            .into_iter()
            .flatten()
            .max_by_key(|c| (c.1, c.2, c.3));
        if let Some((lpj, _, _, _)) = last {
            items.push(hydrate_stored_item_value(conn, session, epoch, parse_json_str(&lpj)?, None, None)?);
        }
        let mut r_stmt = conn.prepare_cached(
            "SELECT payload_json FROM journal_submission_attempts INDEXED BY journal_submission_answered_turn
             WHERE session_id=? AND epoch=? AND current=1 AND request_failure=1
               AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.answeredInTurn.turnItemId') END)=?
               AND json_extract(payload_json,'$.answeredInTurn.via')='start' ORDER BY ordinal",
        )?;
        let mut r_rows = r_stmt.query(params![session, epoch, id])?;
        while let Some(r) = r_rows.next()? {
            submissions.push(parse_json_str(&r.get::<_, String>(0)?)?);
        }
    }
    Ok(json!({
        "kind": "request-failure",
        "snapshot": {
            "sessionId": session,
            "cursor": crate::point_items::context_head(conn, session, epoch)?,
            "items": items,
            "submissions": submissions,
        }
    }))
}

fn read_running_request(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    let mut ctx = StatusContext::new(conn, session, epoch, None)?;
    let running = ctx.running_turn()?;
    let ended_id: Option<String> = if running.is_none() && op["exit"].is_object() {
        let obs = req_i64(&op["exit"], "observedAt")?;
        let fence = req_i64(&op["exit"], "fence")?;
        conn.query_row(
            "SELECT item_id FROM journal_items INDEXED BY journal_items_interrupted_root
             WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind IN ('turn','status')
               AND lifecycle_state='interrupted' AND turn_completed_at IS NOT NULL AND turn_completed_at=?
               AND turn_id IS NOT NULL AND COALESCE(execution_owner, owner_fence)=?
             ORDER BY sequence DESC, sequence_index DESC, ordinal DESC, item_id DESC LIMIT 1",
            params![session, epoch, obs, fence],
            |r| r.get(0),
        )
        .optional()?
    } else {
        None
    };
    let item_id = running
        .map(|(it, _)| it["itemId"].as_str().unwrap_or("").to_owned())
        .or(ended_id);
    let stop_settle = op.get("stopSettle").filter(|v| !v.is_null());
    let req = match item_id {
        Some(iid) => domain_request_mark(conn, session, epoch, stop_settle, "turn", &iid)?,
        None => Value::Null,
    };
    Ok(json!({ "kind": "running-request", "request": req }))
}

fn domain_request_mark(
    conn: &Connection,
    session: &str,
    epoch: &str,
    stop_settle: Option<&Value>,
    kind: &str,
    id: &str,
) -> Result<Value, ReadError> {
    let floor: i64 = conn
        .query_row(
            "SELECT MAX(sequence) FROM journal_items WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1",
            params![session, epoch],
            |r| r.get::<_, Option<i64>>(0),
        )?
        .unwrap_or(0);
    let submission = if kind == "refused-send" {
        query_submission_by_id(conn, session, epoch, id)?
    } else {
        None
    };
    let item_id = if kind == "turn" {
        canonical_item_id(conn, session, epoch, id)?
    } else {
        let Some(sid) = conn
            .query_row(
                "SELECT item_id FROM journal_submission_attempts WHERE session_id=? AND epoch=? AND message_id=? AND current=1",
                params![session, epoch, id],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        else {
            return Ok(Value::Null);
        };
        sid
    };
    let load_item = |iid: &str| -> Result<Option<(Value, bool, i64)>, ReadError> {
        let row = conn
            .query_row(
                "SELECT payload_json, root, COALESCE(execution_owner, owner_fence) AS fence
                 FROM journal_items WHERE session_id=? AND epoch=? AND hidden=0 AND item_id=?",
                params![session, epoch, iid],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)? != 0,
                        r.get::<_, i64>(2)?,
                    ))
                },
            )
            .optional()?;
        match row {
            Some((pj, root, f)) => Ok(Some((
                hydrate_stored_item_value(conn, session, epoch, parse_json_str(&pj)?, None, None)?,
                root,
                f,
            ))),
            None => Ok(None),
        }
    };
    let Some((item, root, fence)) = load_item(&item_id)? else {
        return Ok(Value::Null);
    };
    if !root || item["sequence"].as_i64().unwrap_or(0) <= floor {
        return Ok(Value::Null);
    }
    if kind == "refused-send" {
        let Some(sub) = submission else {
            return Ok(Value::Null);
        };
        if is_command_entry(&item["body"]) || sub["answeredInTurn"]["via"].as_str() == Some("steer")
        {
            return Ok(Value::Null);
        }
        let failed = sub["dispatchState"].as_str() == Some("rejected")
            && classify_dispatch_rejection(&sub).1 == Some("failure");
        let mut out = Map::new();
        out.insert("kind".to_owned(), json!(kind));
        out.insert("id".to_owned(), item["itemId"].clone());
        out.insert("fence".to_owned(), json!(fence));
        out.insert("clientMessageId".to_owned(), json!(id));
        out.insert(
            "mark".to_owned(),
            if failed {
                json!("failure")
            } else {
                sub["dispatchState"].clone()
            },
        );
        if failed {
            if let Some(linked) = sub["answeredInTurn"]["turnItemId"].as_str() {
                let l_canon = canonical_item_id(conn, session, epoch, linked)?;
                out.insert("linkedTurnItemId".to_owned(), json!(l_canon));
                let l_mark =
                    domain_request_mark(conn, session, epoch, stop_settle, "turn", linked)?;
                if !l_mark.is_null() {
                    out.insert("linked".to_owned(), l_mark);
                }
            }
        }
        return Ok(Value::Object(out));
    }
    let Some(turn) = read_turn(&item["body"]) else {
        return Ok(Value::Null);
    };
    let cmd_turn = is_command_turn_with(Some(turn), |k| {
        let cid = canonical_item_id(conn, session, epoch, k).ok()?;
        load_item(&cid).ok().flatten().map(|v| v.0["body"].clone())
    });
    if cmd_turn {
        return Ok(Value::Null);
    }
    let input_cid: Option<String> = match turn["userItemId"].as_str() {
        Some(uid) => {
            let cid = canonical_item_id(conn, session, epoch, uid)?;
            conn.query_row(
                "SELECT message_id FROM journal_submission_attempts WHERE session_id=? AND epoch=? AND item_id=? AND current=1",
                params![session, epoch, cid],
                |r| r.get(0),
            )
            .optional()?
        }
        None => None,
    };
    let state = turn["state"].as_str().unwrap_or("");
    let mark = turn_verdict(state, turn_outcome(turn)).unwrap_or(state);
    let stop = domain_latest_stop(conn, session, epoch, stop_settle)?;
    let person_stopped =
        domain_stop_decides_turn(&stop, turn["turnId"].as_str(), turn["completedAt"].as_f64());
    let mut out = Map::new();
    out.insert("kind".to_owned(), json!(kind));
    out.insert("id".to_owned(), item["itemId"].clone());
    out.insert("fence".to_owned(), json!(fence));
    out.insert("mark".to_owned(), json!(mark));
    out.insert("turnState".to_owned(), json!(state));
    out.insert("personStopped".to_owned(), json!(person_stopped));
    if let Some(cid) = input_cid {
        out.insert("clientMessageId".to_owned(), json!(cid));
    }
    Ok(Value::Object(out))
}

// ---------- observer & work ----------

fn read_observer(
    conn: &Connection,
    session: &str,
    epoch: &str,
    input: &Value,
) -> Result<Value, ReadError> {
    let mut ctx = StatusContext::new(conn, session, epoch, None)?;
    let authority = &input["authority"];
    let work = WorkPolicy::from_authority(&mut ctx, authority)?;
    let current_fence = authority["record"]
        .get("currentFence")
        .and_then(Value::as_i64);
    let bot_session = input["botSession"].as_bool() == Some(true);
    let mut state = read_status_state(&mut ctx, current_fence, Some(&work), bot_session)?;
    if let Some((ref _it, ref dtid)) = work.died_turn(&mut ctx)? {
        if state["summary"]["status"].as_str() == Some("idle")
            && state["latestRequest"]["kind"].as_str() == Some("turn")
            && state["latestRequest"]["id"].as_str() == Some(dtid.as_str())
            && state["latestRequest"]["turnState"].as_str() == Some("running")
        {
            state["summary"]["turnOutcome"] = json!("interruption");
        }
    }
    let goal_rows = read_goal_items(conn, session, epoch)?;
    let goal_continues = work.live_fence.is_some()
        && goal_rows.first().is_some_and(|g| {
            g["body"]["kind"].as_str() == Some("status")
                && crate::journal_rules::is_thread_goal_frame(&g["body"]["providerFrame"])
                && g["body"]["threadGoal"]["state"].as_str() == Some("set")
                && g["body"]["threadGoal"]["goal"]["status"].as_str() == Some("active")
        });
    if goal_continues {
        state["goalContinues"] = Value::Bool(true);
    }
    let start = req_i64(input, "start")?;
    let floor = match input.get("floor").and_then(Value::as_i64) {
        Some(f) => f,
        None => ctx.context_floor()?,
    };
    let first_input_key = input.get("firstInputSubmissionKey").and_then(|v| {
        if v.is_null() {
            Some(None)
        } else {
            v.as_str().map(Some)
        }
    });
    let ind_input = json!({ "start": start, "floor": floor, "stop": authority["stop"] });
    let indicators = read_status_indicators(&mut ctx, &ind_input, Some(&work), first_input_key)?;
    let latest = latest_cut_turn(&mut ctx, 0, None)?;
    let usage_limit_cut = usage_limit_cut_for_latest(&mut ctx, &latest, 0)?;
    let signed_out = if usage_limit_cut.is_null() {
        read_signed_out_continue(&mut ctx, latest)?
    } else {
        Value::Null
    };
    let work_state = read_work_state(&mut ctx, &work, authority)?;
    Ok(json!({
        "kind": "observer",
        "observation": {
            "cursor": { "epoch": ctx.ctx_epoch, "sequence": ctx.sequence },
            "physicalCursor": { "epoch": ctx.epoch, "sequence": ctx.sequence },
            "lastActivityAt": ctx.last_activity_at,
            "authority": authority,
            "state": state,
            "indicators": indicators,
            "usageLimitCut": usage_limit_cut,
            "signedOutContinue": signed_out,
            "work": work_state,
        }
    }))
}

fn read_work(ctx: &mut StatusContext<'_>, input: &Value) -> Result<Value, ReadError> {
    let op = &input["operation"];
    let authority = &input["authority"];
    let work = WorkPolicy::from_authority(ctx, authority)?;
    let kind = req_str(op, "kind")?;
    let res = match kind {
        "input" => {
            let state = read_work_state(ctx, &work, authority)?;
            read_work_input(ctx, op, &state, |c| input_eligibility(c, &work))?
        }
        "opening-send" => {
            let fence = req_i64(op, "fence")?;
            let mut opening = false;
            let mut pending = Vec::new();
            for s in ctx.recoverable_submissions()? {
                if s["dispatchState"].as_str() == Some("pending")
                    && s.get("handedOverAt").is_some_and(|v| !v.is_null())
                    && s["fence"].as_i64() == Some(fence)
                    && work.owes_send(ctx, &s)?
                {
                    pending.push(s);
                }
            }
            if !pending.is_empty() {
                let settled_at: i64 = ctx
                    .conn
                    .query_row(
                        "SELECT MAX(sequence) FROM journal_items
                         WHERE session_id=? AND epoch=? AND turn_marker=1 AND context_clear=0 AND root=1",
                        params![ctx.session, ctx.epoch],
                        |r| r.get::<_, Option<i64>>(0),
                    )?
                    .unwrap_or(-1);
                let mut stmt = ctx.conn.prepare_cached(
                    "SELECT sequence FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND turn_scope_kind='thread'",
                )?;
                for s in pending {
                    if let Some(cid) = s["clientMessageId"].as_str() {
                        if let Some(seq) = stmt
                            .query_row(params![ctx.session, ctx.epoch, submission_key(cid)], |r| {
                                r.get::<_, i64>(0)
                            })
                            .optional()?
                        {
                            if seq > settled_at {
                                opening = true;
                                break;
                            }
                        }
                    }
                }
            }
            json!({ "kind": kind, "opening": opening })
        }
        "state" => {
            let state = read_work_state(ctx, &work, authority)?;
            json!({ "kind": kind, "state": state })
        }
        "turn" => json!({
            "kind": kind,
            "activeTurn": active_turn_json(ctx, &work)?,
            "working": work.working(ctx)?,
        }),
        "child-work" => {
            let newest = newest_turn_or_clear(ctx.conn, ctx.session, ctx.epoch)?;
            let completed_at = newest.as_ref().and_then(newest_turn_completed_at);
            let working = work.working(ctx)?;
            let active_turn = work.active_turn(ctx)?.is_some();
            let mut actionable = false;
            for (it, _) in ctx.select_pending_prompts(None)? {
                let iid = it["itemId"].as_str().unwrap_or("");
                if work.is_current_item(ctx, iid)? && ctx.displayed(iid)?.is_some() {
                    actionable = true;
                    break;
                }
            }
            let mut obj = Map::new();
            obj.insert("kind".to_owned(), json!(kind));
            obj.insert("working".to_owned(), json!(working));
            obj.insert("activeTurn".to_owned(), json!(active_turn));
            obj.insert("actionablePrompt".to_owned(), json!(actionable));
            if let Some(ca) = completed_at {
                obj.insert("newestTurnCompletedAt".to_owned(), ca);
            }
            Value::Object(obj)
        }
        "item" => {
            let iid = req_str(op, "itemId")?;
            json!({ "kind": kind, "current": work.is_current_item(ctx, iid)? })
        }
        "send" => {
            let sub = &op["submission"];
            json!({
                "kind": kind,
                "generationEnded": work.generation_ended(sub),
                "owesSend": work.owes_send(ctx, sub)?,
                "handsOver": work.hands_over(ctx, sub),
                "published": work.published_submission(ctx, sub)?,
            })
        }
        "attempt-ended" => {
            let cid = req_str(op, "clientMessageId")?;
            let send_opt = ctx.submission(cid)?;
            let ended = match send_opt {
                None => false,
                Some(send) => {
                    if is_queued_submission(&send) || !work.allows_observation() {
                        false
                    } else {
                        let facts_raw: Option<String> = ctx
                            .conn
                            .query_row(
                                "SELECT facts_json FROM journal_submission_attempts
                                 WHERE session_id=? AND epoch=? AND message_id=? AND current=1",
                                params![ctx.session, ctx.epoch, cid],
                                |r| r.get(0),
                            )
                            .optional()?;
                        let facts = facts_raw.as_deref().map(parse_json_str).transpose()?;
                        let f_fence = facts
                            .as_ref()
                            .and_then(|v| {
                                v["handover"]["fence"]
                                    .as_i64()
                                    .or_else(|| v["admission"]["fence"].as_i64())
                            })
                            .or_else(|| send["fence"].as_i64())
                            .unwrap_or(0);
                        let f_ended = facts
                            .as_ref()
                            .is_some_and(|v| v["ended"].as_bool() == Some(true));
                        let mut original = send.clone();
                        original["fence"] = json!(f_fence);
                        if work.owes_send(ctx, &original)? {
                            false
                        } else if work.generation_ended(&original)
                            || (send["dispatchState"].as_str() == Some("unknown")
                                && send["recovered"].as_bool() == Some(true))
                        {
                            true
                        } else {
                            f_ended
                        }
                    }
                }
            };
            json!({ "kind": kind, "ended": ended })
        }
        _ => return Err(ReadError::Unsupported),
    };
    Ok(json!({
        "cursor": { "epoch": ctx.ctx_epoch, "sequence": ctx.sequence },
        "physicalCursor": { "epoch": ctx.epoch, "sequence": ctx.sequence },
        "authority": authority,
        "result": res,
    }))
}

fn active_turn_json(ctx: &mut StatusContext<'_>, work: &WorkPolicy) -> Result<Value, ReadError> {
    Ok(match work.active_turn(ctx)? {
        Some((it, tid)) => json!({ "item": it, "turnId": tid }),
        None => Value::Null,
    })
}

fn read_work_state(
    ctx: &mut StatusContext<'_>,
    work: &WorkPolicy,
    authority: &Value,
) -> Result<Value, ReadError> {
    let boundary = ctx.select_boundary(false)?.into_iter().next().map(|v| v.0);
    let floor = ctx.command_floor()?;
    let pending_prompts = ctx.select_pending_prompts(None)?;
    let mut actionable_prompts = Vec::new();
    let mut standings = Map::new();
    let released = work.released_through_fence;
    for (it, _) in &pending_prompts {
        let iid = it["itemId"].as_str().unwrap_or("");
        if work.is_current_item(ctx, iid)? {
            if let Some(d) = ctx.displayed(iid)? {
                actionable_prompts.push(d);
            }
        }
        let st = compute_prompt_standing(ctx, work, released, iid)?;
        standings.insert(iid.to_owned(), json!(st));
    }
    let mut owed = Vec::new();
    for s in ctx.recoverable_submissions()? {
        if (floor == 0 || s["acceptedSequence"].as_i64().unwrap_or(0) > floor)
            && work.owes_send(ctx, &s)?
        {
            owed.push(s);
        }
    }
    let prompt_pending = actionable_prompts
        .iter()
        .any(|it| it["sequence"].as_i64().unwrap_or(0) > floor);
    let handover_owes = owed.iter().any(|s| !is_handover_pending(s));
    let mut owed_entered = Vec::new();
    for s in ctx.entered_submissions()? {
        if work.owes_send(ctx, &s)? {
            owed_entered.push(s);
        }
    }
    let mut owed_sending = Vec::new();
    for s in ctx.sending_submissions()? {
        if work.owes_send(ctx, &s)? {
            owed_sending.push(s);
        }
    }
    let active_turn = active_turn_json(ctx, work)?;
    let opener = if !active_turn.is_null() {
        newest_turn_opener(ctx)?
    } else {
        Value::Null
    };
    let raw_latest = match boundary {
        Some(ref b) if !is_context_clear(&b["body"]) => match read_turn(&b["body"]) {
            Some(t) => {
                let mut turn_obj = t.clone();
                if let Some(m) = turn_obj.as_object_mut() {
                    m.remove("kind");
                }
                json!({
                    "itemId": b["itemId"],
                    "observedAt": b["observedAt"],
                    "turn": turn_obj,
                })
            }
            None => Value::Null,
        },
        _ => Value::Null,
    };
    let latest_turn = work.published_latest_turn(ctx, raw_latest)?;
    let ended_settle = &authority["ended"];
    let _ = ended_settle;
    Ok(json!({
        "promptStandings": {
            "cursor": { "epoch": ctx.epoch, "sequence": ctx.sequence },
            "items": standings,
        },
        "commandAdmission": {
            "promptPending": prompt_pending,
            "owesSend": !owed.is_empty(),
            "handoverOwesSend": handover_owes,
        },
        "liveFence": work.live_fence,
        "allowsObservation": work.allows_observation(),
        "working": work.working(ctx)?,
        "owesAnySend": work.owes_any_send(ctx)?,
        "owedEnteredSubmissions": owed_entered,
        "owedSendingSubmissions": owed_sending,
        "activeTurn": active_turn,
        "activeTurnOpener": opener,
        "latestTurn": latest_turn,
        "actionablePrompts": actionable_prompts,
        "restatedSubmissions": work.restated_submissions(ctx)?,
        "viewKey": work.view_key(),
        "workViewKey": work.work_view_key(ctx)?,
    }))
}

fn compute_prompt_standing(
    ctx: &mut StatusContext<'_>,
    work: &WorkPolicy,
    released_through: Option<i64>,
    item_id: &str,
) -> Result<&'static str, ReadError> {
    let Some(item) = ctx.displayed(item_id)? else {
        return Ok("gone");
    };
    let body = &item["body"];
    let kind = body["kind"].as_str();
    if !matches!(kind, Some("approval" | "question"))
        || body["resolution"]["state"].as_str() != Some("pending")
    {
        return Ok("gone");
    }
    let tid = item["turnScope"]["turnItemId"]
        .as_str()
        .filter(|_| item["turnScope"]["kind"].as_str() == Some("turn"))
        .map(str::to_owned);
    let turn_state = match tid {
        Some(t) => ctx.displayed(&t)?.and_then(|ti| {
            read_turn(&ti["body"])
                .and_then(|tb| tb["state"].as_str())
                .map(str::to_owned)
        }),
        None => None,
    };
    if matches!(turn_state.as_deref(), Some("completed" | "interrupted")) {
        return Ok("gone");
    }
    let fence = ctx.item_fence(item_id)?;
    if let Some(f) = fence {
        let proven_ended = work
            .ended
            .as_ref()
            .is_some_and(|(ef, rg, _)| *rg && *ef == f)
            || work.replaced.is_some_and(|(rf, _)| f <= rf)
            || released_through.is_some_and(|rf| f <= rf);
        if proven_ended {
            return Ok("gone");
        }
    }
    if work.owner_unverifiable {
        return Ok("unknown");
    }
    match work.live_fence {
        None => Ok("gone"),
        Some(lf) if fence.is_some_and(|f| f < lf) => Ok("gone"),
        Some(_) => Ok(if turn_state.as_deref() == Some("running") {
            "pending"
        } else {
            "unknown"
        }),
    }
}

fn newest_turn_opener(ctx: &mut StatusContext<'_>) -> Result<Value, ReadError> {
    let mut stream = ctx.item_stream(&["prompt=1"], &[], "", false);
    while let Some((it, _)) = stream.next(ctx)? {
        if is_root_item(&it) && it["turnScope"]["kind"].as_str() != Some("turn") {
            let iid = it["itemId"].as_str().unwrap_or("");
            return Ok(ctx.displayed(iid)?.unwrap_or(it));
        }
    }
    Ok(Value::Null)
}

// ---------- Eligibility & queue ----------

struct InputEligibility {
    blocked: bool,
    prompts_nonempty: bool,
    pending: bool,
    handover: Vec<Value>,
    active_turn_id: Option<String>,
}

fn input_eligibility(
    ctx: &mut StatusContext<'_>,
    work: &WorkPolicy,
) -> Result<InputEligibility, ReadError> {
    let blocked = read_record_blocked(ctx)?;
    let mut prompts_nonempty = false;
    for (it, _) in ctx.select_pending_prompts(None)? {
        let iid = it["itemId"].as_str().unwrap_or("");
        if work.is_current_item(ctx, iid)? && ctx.displayed(iid)?.is_some() {
            prompts_nonempty = true;
            break;
        }
    }
    let pending = ctx.first_queued_input()?.is_some();
    let mut handover = Vec::new();
    for s in ctx.entered_submissions()? {
        if work.owes_send(ctx, &s)? {
            handover.push(s);
        }
    }
    let active_turn_id = work.active_turn(ctx)?.map(|(_, tid)| tid);
    Ok(InputEligibility {
        blocked,
        prompts_nonempty,
        pending,
        handover,
        active_turn_id,
    })
}

fn resolved_input_eligibility(
    ctx: &mut StatusContext<'_>,
    work_state: &Value,
) -> Result<InputEligibility, ReadError> {
    Ok(InputEligibility {
        blocked: read_record_blocked(ctx)?,
        prompts_nonempty: work_state["actionablePrompts"]
            .as_array()
            .is_some_and(|a| !a.is_empty()),
        pending: ctx.first_queued_input()?.is_some(),
        handover: work_state["owedEnteredSubmissions"]
            .as_array()
            .cloned()
            .unwrap_or_default(),
        active_turn_id: work_state["activeTurn"]["turnId"]
            .as_str()
            .map(str::to_owned),
    })
}

fn read_record_blocked(ctx: &StatusContext<'_>) -> Result<bool, ReadError> {
    let raw = match &ctx.record_json {
        Some(s) => Some(s.clone()),
        None => ctx
            .conn
            .query_row(
                "SELECT record_json FROM agent_session_records WHERE session_id=?",
                params![ctx.session],
                |r| r.get::<_, String>(0),
            )
            .optional()?,
    };
    let Some(rjson) = raw else { return Ok(true) };
    let val = parse_json_str(&rjson)?;
    let lease = &val["lease"];
    let live_ok =
        lease["claimStatus"].as_str() != Some("live") || lease["ownerProcess"].is_object();
    if val.get("schemaVersion").and_then(Value::as_i64) != Some(2)
        || val.get("sessionId").and_then(Value::as_str) != Some(ctx.session)
        || !val.get("location").is_some_and(Value::is_object)
        || !val.get("providerHandleChain").is_some_and(Value::is_array)
        || !lease.is_object()
        || lease.get("sessionId").and_then(Value::as_str) != Some(ctx.session)
        || !live_ok
    {
        return Err(ReadError::Message(
            "input admission requires a readable session record".to_owned(),
        ));
    }
    Ok(matches!(
        val["rewind"]["phase"].as_str(),
        Some("prepared" | "provider-succeeded")
    ))
}

fn pick_eligible_queue_card(
    conn: &Connection,
    session: &str,
    epoch: &str,
    facts: &Value,
    now: i64,
    allow_steer: bool,
    elig: &InputEligibility,
) -> Result<Value, ReadError> {
    let steer = elig.active_turn_id.is_some();
    if elig.blocked || elig.prompts_nonempty || elig.pending || (steer && !allow_steer) {
        return Ok(Value::Null);
    }
    let mail_only = !elig.handover.is_empty();
    let owed_agents = elig.handover.len() < 32
        && elig.handover.iter().all(|s| {
            s["source"]["kind"].as_str() == Some("agent") && s["queuedMessageId"].is_string()
        });
    if mail_only && !(steer && owed_agents) {
        return Ok(Value::Null);
    }
    let reopen_floor = match (
        facts["reopenFloor"]["epoch"].as_str(),
        facts["reopenFloor"]["sequence"].as_i64(),
    ) {
        (Some(e), Some(s)) => Some((e, s)),
        _ => None,
    };
    Ok(select_queue_card(
        conn,
        session,
        epoch,
        reopen_floor,
        now,
        true,
        steer,
        mail_only,
        &custody_facts(facts),
    )?
    .unwrap_or(Value::Null))
}

fn read_work_input(
    ctx: &mut StatusContext<'_>,
    op: &Value,
    state: &Value,
    eligibility: impl FnOnce(&mut StatusContext<'_>) -> Result<InputEligibility, ReadError>,
) -> Result<Value, ReadError> {
    let now = req_i64(op, "now")?;
    let allow_steer = op["allowSteer"].as_bool().unwrap_or(false);
    let picked = eligibility(ctx).and_then(|elig| {
        pick_eligible_queue_card(
            ctx.conn,
            ctx.session,
            ctx.epoch,
            &op["facts"],
            now,
            allow_steer,
            &elig,
        )
    });
    let failure = match picked {
        Ok(card) => {
            return Ok(json!({
                "kind": "input",
                "state": state,
                "queue": { "card": card },
            }))
        }
        Err(ReadError::Message(msg)) => msg,
        Err(ReadError::Sqlite(e)) => e.to_string(),
        Err(e) => return Err(e),
    };
    Ok(json!({
        "kind": "input",
        "state": state,
        "queue": { "failure": { "message": failure, "name": "Error" } },
    }))
}

// ---------- status-indicators ----------

fn read_status_indicators(
    ctx: &mut StatusContext<'_>,
    input: &Value,
    work: Option<&WorkPolicy>,
    override_first_key: Option<Option<&str>>,
) -> Result<Value, ReadError> {
    let start = req_i64(input, "start")?;
    let floor = req_i64(input, "floor")?;
    let stop = match input.get("stop") {
        None => ctx.stop.clone(),
        Some(v) => v.clone(),
    };
    let opened_after = stop["settle"]["failedOn"]["openedAfter"].as_i64();
    let submissions = ctx.status_inputs(opened_after)?;

    let first_input_key: Option<String> = match override_first_key {
        Some(Some(k)) => Some(k.to_owned()),
        Some(None) | None => {
            let mut ids = Vec::new();
            let mut seen = HashSet::new();
            for s in &submissions {
                if let Some(cid) = s["clientMessageId"].as_str() {
                    if seen.insert(cid.to_owned()) {
                        ids.push(cid.to_owned());
                    }
                }
            }
            for cid in related_input_ids(ctx, start, floor)? {
                if seen.insert(cid.clone()) {
                    ids.push(cid);
                }
            }
            let mut cands = Vec::new();
            for cid in ids {
                if let Some(ord) = ctx.input_ordinal(&cid)? {
                    if ord >= start {
                        cands.push((ord, cid));
                    }
                }
            }
            cands.sort_by_key(|(o, _)| *o);
            let mut picked = None;
            for (_, cid) in cands {
                let native = ctx.displayed(&submission_key(&cid))?;
                let item = match native {
                    Some(n) => Some(n),
                    None => match ctx
                        .submission(&cid)?
                        .and_then(|s| s["providerItemId"].as_str().map(str::to_owned))
                    {
                        Some(pid) => ctx.displayed(&pid)?,
                        None => None,
                    },
                };
                if let Some(it) = item {
                    if it["sequence"].as_i64().unwrap_or(0) > floor
                        && it["body"]["kind"].as_str() == Some("message")
                        && it["body"]["role"].as_str() == Some("user")
                        && is_root_item(&it)
                        && it["body"].get("command").is_none_or(Value::is_null)
                    {
                        picked = Some(json!([ctx.ctx_epoch, cid]).to_string());
                        break;
                    }
                }
            }
            picked
        }
    };

    let last_accepted = submissions
        .iter()
        .rev()
        .find(|s| s["dispatchState"].as_str() == Some("accepted"))
        .and_then(|s| s["clientMessageId"].as_str())
        .unwrap_or("");
    let accepted_send_key = format!("{}:{last_accepted}", ctx.ctx_epoch);
    let stopping = read_stopping(ctx, &stop, &submissions, work)?;

    Ok(json!({
        "acceptedSendKey": accepted_send_key,
        "firstInputSubmissionKey": first_input_key,
        "submissionCount": ctx.submission_count,
        "stopping": stopping,
    }))
}

fn related_input_ids(
    ctx: &StatusContext<'_>,
    start: i64,
    floor: i64,
) -> Result<Vec<String>, ReadError> {
    let mut ids = Vec::new();
    let mut cursor = (floor, 0i64, -1i64);
    let mut stmt = ctx.conn.prepare_cached(
        "SELECT i.sequence, i.sequence_index, i.ordinal, s.message_id
         FROM journal_items i LEFT JOIN journal_submission_attempts s
           ON s.session_id=i.session_id AND s.epoch=i.epoch AND s.current=1 AND s.item_id=i.item_id AND s.ordinal>=?
         WHERE i.session_id=? AND i.epoch=? AND i.hidden=0 AND i.prompt=1 AND i.sequence>?
           AND (i.sequence, i.sequence_index, i.ordinal) > (?, ?, ?)
         ORDER BY i.sequence, i.sequence_index, i.ordinal LIMIT ?",
    )?;
    loop {
        let mut rows = stmt.query(params![
            start,
            ctx.session,
            ctx.epoch,
            floor,
            cursor.0,
            cursor.1,
            cursor.2,
            PAGE as i64
        ])?;
        let mut count = 0usize;
        while let Some(r) = rows.next()? {
            cursor = (r.get(0)?, r.get(1)?, r.get(2)?);
            if let Some(mid) = r.get::<_, Option<String>>(3)? {
                ids.push(mid);
            }
            count += 1;
        }
        if count < PAGE {
            break;
        }
    }
    let mut after = String::new();
    let mut s_stmt = ctx.conn.prepare_cached(
        "SELECT steer_turn_item_id FROM journal_submission_attempts
         WHERE session_id=? AND epoch=? AND current=1 AND steer_turn_item_id IS NOT NULL
           AND steer_turn_item_id>?
         GROUP BY steer_turn_item_id ORDER BY steer_turn_item_id LIMIT ?",
    )?;
    let mut chk_stmt = ctx.conn.prepare_cached(
        "SELECT 1 FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0",
    )?;
    let mut latest_steer = ctx.conn.prepare_cached(
        "SELECT message_id FROM journal_submission_attempts INDEXED BY journal_submission_steer
         WHERE session_id=? AND epoch=? AND current=1 AND steer_turn_item_id=?
         ORDER BY accepted_sequence DESC, ordinal DESC LIMIT 1",
    )?;
    loop {
        let mut rows = s_stmt.query(params![ctx.session, ctx.epoch, after, PAGE as i64])?;
        let mut count = 0usize;
        while let Some(r) = rows.next()? {
            let stid = r.get::<_, String>(0)?;
            after = stid.clone();
            count += 1;
            if chk_stmt
                .query_row(params![ctx.session, ctx.epoch, stid], |_| Ok(()))
                .optional()?
                .is_some()
            {
                if let Some(mid) = latest_steer
                    .query_row(params![ctx.session, ctx.epoch, stid], |r| {
                        r.get::<_, String>(0)
                    })
                    .optional()?
                {
                    ids.push(mid);
                }
            }
        }
        if count < PAGE {
            break;
        }
    }
    Ok(ids)
}

fn active_turn_id_from_boundary(
    ctx: &mut StatusContext<'_>,
    boundary_opt: Option<&Value>,
    work: Option<&WorkPolicy>,
) -> Result<Option<String>, ReadError> {
    let Some(item) = boundary_opt else {
        return Ok(None);
    };
    if is_context_clear(&item["body"]) {
        return Ok(None);
    }
    let Some(turn) = read_turn(&item["body"]) else {
        return Ok(None);
    };
    if turn["state"].as_str() != Some("running") {
        return Ok(None);
    }
    if let Some(w) = work {
        let iid = item["itemId"].as_str().unwrap_or("");
        if !w.is_current_item(ctx, iid)? {
            return Ok(None);
        }
    }
    Ok(turn["turnId"].as_str().map(str::to_owned))
}

fn read_stopping(
    ctx: &mut StatusContext<'_>,
    stop: &Value,
    submissions: &[Value],
    work: Option<&WorkPolicy>,
) -> Result<bool, ReadError> {
    if stop.is_null() || !stop_is_a_persons(stop["event"]["reason"].as_str()) {
        return Ok(false);
    }
    if stop["settle"]["settling"].as_bool() == Some(true) {
        return Ok(true);
    }
    let failed = &stop["settle"]["failedOn"];
    let bound = stop["event"]["turnId"]
        .as_str()
        .or_else(|| stop["settle"]["turnId"].as_str())
        .or_else(|| failed["turnId"].as_str());
    let boundary = ctx.select_boundary(false)?.into_iter().next().map(|v| v.0);
    let live = active_turn_id_from_boundary(ctx, boundary.as_ref(), work)?;
    if let Some(b) = bound {
        return Ok(Some(b) == live.as_deref());
    }
    let Some(oa) = failed.get("openedAfter").and_then(Value::as_i64) else {
        return Ok(false);
    };
    let mut sent_since: Option<i64> = None;
    for s in submissions {
        if s["dispatchState"].as_str() != Some("rejected") {
            if let Some(at) = s["acceptedSequence"].as_i64() {
                if at > oa {
                    sent_since = Some(sent_since.map_or(at, |m| m.min(at)));
                }
            }
        }
    }
    let mut preds = vec!["turn_id IS NOT NULL".to_owned(), "sequence>?".to_owned()];
    let mut p: Vec<rusqlite::types::Value> = vec![oa.into()];
    if let Some(ss) = sent_since {
        preds.push("sequence<?".to_owned());
        p.push(ss.into());
    }
    let pred_refs: Vec<&str> = preds.iter().map(String::as_str).collect();
    let first = ctx.select_items(false, &pred_refs, &p, "", true, true, None)?;
    let first_turn = first
        .first()
        .and_then(|(it, _)| read_turn(&it["body"]))
        .and_then(|t| t["turnId"].as_str());
    Ok(match first_turn {
        None => sent_since.is_none(),
        Some(ft) => Some(ft) == live.as_deref(),
    })
}

// ---------- status-state ----------

fn read_status_state(
    ctx: &mut StatusContext<'_>,
    current_fence: Option<i64>,
    work: Option<&WorkPolicy>,
    bot_session: bool,
) -> Result<Value, ReadError> {
    let status_inputs_all = ctx.status_inputs(None)?;
    let has_request = ctx.has_request_item()?
        || status_inputs_all.iter().any(|s| {
            s["dispatchState"].as_str() == Some("accepted")
                || is_unanswered_dispatch(s, current_fence)
                || (s["dispatchState"].as_str() == Some("rejected")
                    && classify_dispatch_rejection(s).1 == Some("failure"))
        });
    if !has_request {
        return Ok(json!({
            "summary": { "status": Value::Null, "latestPrompt": "" },
            "latestRequest": Value::Null,
            "owesWork": false,
            "pendingPromptIds": [],
        }));
    }

    let prompt_row = ctx
        .select_items(false, &["prompt=1"], &[], "", false, true, None)?
        .into_iter()
        .next()
        .map(|v| v.0);
    let floor = ctx
        .select_clear()?
        .first()
        .and_then(|(it, _)| it["sequence"].as_i64())
        .unwrap_or(0);

    let idx = if index_exists(ctx.conn, "journal_items_root_turn_position")? {
        "INDEXED BY journal_items_root_turn_position"
    } else {
        "INDEXED BY journal_items_status_turn"
    };
    let turns = ItemStream {
        indexed_by: idx.to_owned(),
        ..floor_stream(ctx, &["turn_id IS NOT NULL", "root=1"], floor)
    };
    let users_unk = floor_stream(ctx, &["prompt=1", "turn_scope_kind='unknown'"], floor);
    let failed = ctx.failed_items(floor)?;
    let mut requests = Newest::new(ctx, vec![turns, users_unk, failed])?;

    let mut latest_request = Value::Null;
    let mut latest_turn_ordinal: Option<(String, i64)> = None;
    while let Some((item, pos)) = requests.next(ctx)? {
        let iid = item["itemId"].as_str().unwrap_or("");
        if latest_turn_ordinal.is_none() && item["body"]["kind"].as_str() == Some("turn") {
            latest_turn_ordinal = Some((iid.to_owned(), pos.ordinal));
        }
        let sub = ctx
            .input_for_item(iid)?
            .filter(|s| floor == 0 || s["acceptedSequence"].as_i64().unwrap_or(0) > floor);
        let Some(displayed) = ctx.displayed(iid)? else {
            continue;
        };
        if let Some(cand) = status_request_from_item(ctx, &displayed, sub.as_ref(), floor)? {
            latest_request = cand;
            break;
        }
    }

    let prose_preds =
        ["root=1 AND message_role='assistant' AND command_entry=0 AND assistant_prose=1"];
    let streams = vec![
        floor_stream(ctx, &prose_preds, floor),
        floor_stream(ctx, &["prompt=1"], floor),
    ];
    let mut messages = Newest::new(ctx, streams)?;
    let mut assistant = String::new();
    let mut assistant_row: Option<(Value, Pos)> = None;
    while let Some(row) = messages.next(ctx)? {
        let (ref it, _) = row;
        if is_command_row_ctx(ctx, it, floor)? || codex_browser_completion_title(it) {
            continue;
        }
        assistant = root_assistant_prose(it);
        if it["body"]["kind"].as_str() == Some("message")
            && it["body"]["role"].as_str() == Some("user")
        {
            assistant = String::new();
        } else if assistant.trim().is_empty() {
            continue;
        }
        assistant_row = Some(row);
        break;
    }
    let mut quiet_answer = bot_session && is_quiet_bot_result(&assistant);
    if quiet_answer {
        // After a bot's quiet answer, its preview is its newest answer that said something.
        let (prose, still_quiet) = quiet_fallback(
            ctx,
            floor,
            assistant_row.as_ref(),
            latest_turn_ordinal.as_ref(),
        )?;
        assistant = prose;
        quiet_answer = still_quiet;
    }
    let last_asst_src = if bot_session {
        strip_quiet_bot_marker(&assistant)
    } else {
        assistant
    };
    let last_assistant_message = normalize_optional_field(&last_asst_src, MAX_FIELD_LEN);
    let latest_prompt = normalize_prompt_field(&match prompt_row {
        Some(pr) => latest_structured_prompt(&[pr]),
        None => String::new(),
    });

    let raw_pending = ctx.select_pending_prompts(Some(floor))?;
    let mut pending = Vec::new();
    let mut actionable = Vec::new();
    for (it, _) in raw_pending {
        let iid = it["itemId"].as_str().unwrap_or("");
        if let Some(d) = ctx.displayed(iid)? {
            if work.is_none() || work.unwrap().is_current_item(ctx, iid)? {
                actionable.push(d.clone());
            }
            pending.push(d);
        }
    }
    let boundary = ctx.select_boundary(false)?.into_iter().next();
    let cur_boundary =
        boundary.filter(|(it, _)| floor == 0 || it["sequence"].as_i64().unwrap_or(0) > floor);
    let active = active_turn_id_from_boundary(ctx, cur_boundary.as_ref().map(|v| &v.0), work)?;
    let submissions: Vec<Value> = status_inputs_all
        .into_iter()
        .filter(|s| floor == 0 || s["acceptedSequence"].as_i64().unwrap_or(0) > floor)
        .collect();
    let mut owes_work = active.is_some();
    if !owes_work {
        if let Some(w) = work {
            for s in &submissions {
                if w.owes_send(ctx, s)? {
                    owes_work = true;
                    break;
                }
            }
        } else {
            owes_work = submissions
                .iter()
                .any(|s| is_unanswered_dispatch(s, current_fence));
        }
    }
    let status = if !actionable.is_empty() {
        "attention"
    } else if owes_work {
        "working"
    } else {
        "idle"
    };

    let mut tool_item: Option<Value> = None;
    if status == "working" {
        if let Some((ref cb_it, cb_pos)) = cur_boundary {
            if read_turn(&cb_it["body"]).and_then(|t| t["state"].as_str()) == Some("running") {
                let running_tools = ctx.select_items(
                    false,
                    &[
                        "root=1 AND kind='tool-call' AND lifecycle_state='running' AND (lifecycle_state IN ('running','pending') OR live_work=1)",
                        "(sequence,sequence_index,ordinal)>(?,?,?)",
                    ],
                    &[cb_pos.sequence.into(), cb_pos.sequence_index.into(), cb_pos.ordinal.into()],
                    "INDEXED BY journal_items_unsettled",
                    false,
                    true,
                    None,
                )?;
                let chosen = if let Some(first) = running_tools.into_iter().next() {
                    Some(first)
                } else {
                    ctx.select_items(
                        false,
                        &[
                            "root=1 AND kind IN ('tool-call','diff')",
                            "(sequence,sequence_index,ordinal)>(?,?,?)",
                        ],
                        &[
                            cb_pos.sequence.into(),
                            cb_pos.sequence_index.into(),
                            cb_pos.ordinal.into(),
                        ],
                        "",
                        false,
                        true,
                        None,
                    )?
                    .into_iter()
                    .next()
                };
                if let Some((ti, _)) = chosen {
                    let iid = ti["itemId"].as_str().unwrap_or("");
                    tool_item = ctx.displayed(iid)?;
                }
            }
        }
    }
    let (tool_name, tool_input) = match tool_item {
        Some(ref ti) if matches!(ti["body"]["kind"].as_str(), Some("tool-call" | "diff")) => {
            let b = &ti["body"];
            let name = if b["kind"].as_str() == Some("diff") {
                "Diff"
            } else {
                b["name"].as_str().unwrap_or("")
            };
            let input_val = if b["kind"].as_str() == Some("diff") {
                let mut m = Map::new();
                m.insert("path".to_owned(), b["path"].clone());
                if let Some(ps) = b.get("paths").filter(|v| !v.is_null()) {
                    m.insert("paths".to_owned(), ps.clone());
                }
                Value::Object(m)
            } else {
                b["input"].clone()
            };
            (
                normalize_optional_field(name, 120),
                normalize_optional_field(&describe_tool_input(&input_val), MAX_TOOL_INPUT_LEN),
            )
        }
        _ => (None, None),
    };

    let request = if status == "idle" {
        &latest_request
    } else {
        &Value::Null
    };
    let turn_outcome_val = if request.is_null() {
        None
    } else if request["turnState"].as_str() == Some("interrupted") && request["outcome"].is_null() {
        let cut = read_orca_stop_cut(ctx, floor)?;
        if cut.is_object() {
            let cause = cut["cause"].as_str().unwrap_or("");
            if matches!(cause, "crash" | "reboot") {
                Some("interruption")
            } else {
                Some("cancellation")
            }
        } else {
            Some("interruption")
        }
    } else {
        request["outcome"].as_str()
    };

    let latest_turn = if status == "working" {
        let mut p = Vec::new();
        let mut preds = vec!["turn_id IS NOT NULL".to_owned()];
        if floor > 0 {
            preds.push("sequence>?".to_owned());
            p.push(floor.into());
        }
        let pref: Vec<&str> = preds.iter().map(String::as_str).collect();
        ctx.select_items(false, &pref, &p, "", false, true, None)?
            .into_iter()
            .next()
            .map(|v| v.0)
    } else {
        None
    };

    let status_started_at: Option<Value> = match status {
        "attention" => {
            let mut own: Option<i64> = None;
            let mut sub: Option<i64> = None;
            for it in &pending {
                if matches!(it["body"]["kind"].as_str(), Some("approval" | "question"))
                    && it["body"]["resolution"]["state"].as_str() == Some("pending")
                {
                    let obs = it["observedAt"].as_i64().unwrap_or(0);
                    if is_root_item(it) {
                        own = Some(own.map_or(obs, |m| m.min(obs)));
                    } else {
                        sub = Some(sub.map_or(obs, |m| m.min(obs)));
                    }
                }
            }
            own.or(sub).map(|n| json!(n))
        }
        "idle" => request.get("settledAt").filter(|v| !v.is_null()).cloned(),
        _ => match latest_turn {
            Some(ref lt)
                if read_turn(&lt["body"]).and_then(|t| t["state"].as_str()) == Some("running") =>
            {
                let t = read_turn(&lt["body"]).unwrap();
                Some(
                    t.get("requestedAt")
                        .or_else(|| t.get("startedAt"))
                        .or_else(|| lt.get("observedAt"))
                        .cloned()
                        .unwrap_or(Value::Null),
                )
                .filter(|v| !v.is_null())
            }
            _ => submissions
                .iter()
                .filter(|s| is_unanswered_dispatch(s, current_fence))
                .filter_map(|s| s["submittedAt"].as_i64())
                .min()
                .map(|n| json!(n)),
        },
    };

    let turn_failure = if turn_outcome_val == Some("failure") {
        read_turn_failure(ctx, floor, request)?
    } else {
        None
    };
    let open_async_q = read_open_async_question(ctx, floor)?;

    let mut summary = Map::new();
    summary.insert("status".to_owned(), json!(status));
    summary.insert("latestPrompt".to_owned(), json!(latest_prompt));
    if let Some(tn) = tool_name {
        summary.insert("toolName".to_owned(), json!(tn));
    }
    if let Some(ti) = tool_input {
        summary.insert("toolInput".to_owned(), json!(ti));
    }
    if let Some(lam) = last_assistant_message {
        summary.insert("lastAssistantMessage".to_owned(), json!(lam));
    }
    if let Some(to) = turn_outcome_val {
        summary.insert("turnOutcome".to_owned(), json!(to));
    }
    if let Some(ssa) = status_started_at {
        summary.insert("statusStartedAt".to_owned(), ssa);
    }
    if let Some(oaq) = open_async_q {
        summary.insert("openAsyncQuestion".to_owned(), oaq);
    }
    if status == "attention" {
        if let Some(first) = actionable.first() {
            let b = &first["body"];
            match b["kind"].as_str() {
                Some("question") => {
                    if let Some(q) = normalize_optional_field(
                        b["question"].as_str().unwrap_or(""),
                        MAX_FIELD_LEN,
                    ) {
                        summary.insert("awaitsBlockingQuestion".to_owned(), json!({ "text": q }));
                    }
                    if actionable
                        .iter()
                        .all(|it| it["body"]["kind"].as_str() == Some("question"))
                    {
                        summary.insert("attentionAsksOnlyQuestions".to_owned(), Value::Bool(true));
                    }
                }
                Some("approval") => {
                    let tn = b["toolName"].as_str().unwrap_or("").trim();
                    let fb = b["displayName"]
                        .as_str()
                        .or_else(|| b["title"].as_str())
                        .unwrap_or("")
                        .trim();
                    let chosen = if !tn.is_empty() { tn } else { fb };
                    if let Some(tool) = normalize_optional_field(chosen, 120) {
                        let line = if b["detail"].is_null() {
                            None
                        } else {
                            describe_tool_input(&b["detail"])
                                .split('\n')
                                .find(|s| !s.trim().is_empty())
                                .and_then(|s| normalize_optional_field(s, MAX_TOOL_INPUT_LEN))
                        };
                        summary.insert(
                            "awaitsApproval".to_owned(),
                            match line {
                                Some(inp) => json!({ "tool": tool, "input": inp }),
                                None => json!({ "tool": tool }),
                            },
                        );
                    }
                }
                _ => {}
            }
        }
    }

    let pending_ids: Vec<Value> = if status == "attention" {
        actionable.iter().map(|it| it["itemId"].clone()).collect()
    } else {
        Vec::new()
    };
    let mut out = Map::new();
    out.insert("latestRequest".to_owned(), latest_request);
    if let Some(tf) = turn_failure {
        out.insert("turnFailure".to_owned(), tf);
    }
    if quiet_answer {
        out.insert("quietAnswer".to_owned(), Value::Bool(true));
    }
    out.insert("owesWork".to_owned(), json!(status != "idle" && owes_work));
    out.insert("pendingPromptIds".to_owned(), Value::Array(pending_ids));
    out.insert("summary".to_owned(), Value::Object(summary));
    Ok(Value::Object(out))
}

/// One newest-first or oldest-first walk; a payload is hydrated only when its row is reached.
/// The preview prose and whether the answer still reads as quiet.
fn quiet_fallback(
    ctx: &mut StatusContext<'_>,
    floor: i64,
    assistant_row: Option<&(Value, Pos)>,
    latest_turn_ordinal: Option<&(String, i64)>,
) -> Result<(String, bool), ReadError> {
    let mut fallback = String::new();
    let mut next_turn: Option<Option<Pos>> = None;
    let mut boundaries: Option<std::vec::IntoIter<Pos>> = None;
    let mut boundary: Option<Pos> = None;
    let mut next_boundary: Option<Pos> = None;
    let mut prose_rows = floor_stream(
        ctx,
        &["root=1 AND message_role='assistant' AND command_entry=0 AND assistant_prose=1"],
        floor,
    );
    while let Some((item, position)) = prose_rows.next(ctx)? {
        let prose = if is_command_row_ctx(ctx, &item, floor)? {
            String::new()
        } else {
            root_assistant_prose(&item)
        };
        if prose.trim().is_empty() || is_quiet_bot_result(&prose) {
            continue;
        }
        if fallback.is_empty() {
            fallback.clone_from(&prose);
        }
        let Some((row, row_pos)) = assistant_row else {
            break;
        };
        let scope = &row["turnScope"];
        if scope["kind"].as_str() != Some("turn")
            || item["turnScope"]["kind"].as_str() != Some("turn")
            || item["turnScope"]["turnItemId"] != scope["turnItemId"]
        {
            break;
        }
        let turn_item_id = scope["turnItemId"].as_str().unwrap_or("");
        // Execution turns run serially, even when local commands interleave with an active turn.
        let next_turn = match next_turn {
            Some(found) => found,
            None => {
                let found = ctx
                    .select_items(
                        false,
                        &[
                            "root=1 AND turn_id IS NOT NULL AND queue_command_turn=0",
                            "(sequence,sequence_index,ordinal)>(?,?,?)",
                        ],
                        &[
                            row_pos.sequence.into(),
                            row_pos.sequence_index.into(),
                            row_pos.ordinal.into(),
                        ],
                        "INDEXED BY journal_items_teardown_turn",
                        true,
                        true,
                        None,
                    )?
                    .first()
                    .map(|(_, pos)| *pos);
                next_turn = Some(found);
                found
            }
        };
        let walk = match boundaries.as_mut() {
            Some(walk) => walk,
            None => {
                if !marker_follows_work(ctx, turn_item_id, position, next_turn)? {
                    return Ok((prose, false));
                }
                let after = latest_turn_ordinal
                    .filter(|(id, _)| id == turn_item_id)
                    .map(|(_, ordinal)| *ordinal);
                let walk = boundaries.insert(
                    reply_boundaries(ctx, turn_item_id, *row_pos, after, floor)?.into_iter(),
                );
                boundary = walk.next();
                if boundary.is_none() {
                    break;
                }
                walk
            }
        };
        // Both walks descend: advance past boundaries after this prose to find the nearest one.
        while let Some(newer) = boundary.filter(|b| position_key(*b) > position_key(position)) {
            next_boundary = Some(newer);
            boundary = walk.next();
        }
        if let Some(end) = next_boundary.filter(|b| position_key(*b) > position_key(position)) {
            if !marker_follows_work(ctx, turn_item_id, position, Some(end))? {
                return Ok((prose, false));
            }
        }
        if boundary.is_none() {
            break;
        }
    }
    Ok((fallback, true))
}

fn position_key(pos: Pos) -> (i64, i64, i64) {
    (pos.sequence, pos.sequence_index, pos.ordinal)
}

/// Completed task teardown can follow an answer without turning it into commentary.
fn marker_follows_work(
    ctx: &mut StatusContext<'_>,
    turn_item_id: &str,
    after: Pos,
    before: Option<Pos>,
) -> Result<bool, ReadError> {
    let mut preds = vec![
        "root=1 AND kind IN ('tool-call','diff')",
        "(sequence,sequence_index,ordinal)>(?,?,?)",
        "turn_item_id=?",
    ];
    let mut params: Vec<rusqlite::types::Value> = vec![
        after.sequence.into(),
        after.sequence_index.into(),
        after.ordinal.into(),
        turn_item_id.to_owned().into(),
    ];
    if let Some(before) = before {
        preds.push("(sequence,sequence_index,ordinal)<(?,?,?)");
        params.push(before.sequence.into());
        params.push(before.sequence_index.into());
        params.push(before.ordinal.into());
    }
    let mut tools = ItemStream {
        limit: 1,
        ..ctx.item_stream(
            &preds,
            &params,
            "INDEXED BY journal_items_status_tool",
            false,
        )
    };
    let mut suffix = TaskTeardown::default();
    let mut any = false;
    while let Some((item, _)) = tools.next(ctx)? {
        if !suffix.extend(&item["body"]) {
            return Ok(true);
        }
        any = true;
    }
    Ok(any && suffix.is_lookup_only())
}

/// Positions of this turn's reply boundaries before the answer, newest first.
fn reply_boundaries(
    ctx: &StatusContext<'_>,
    turn_item_id: &str,
    before: Pos,
    after_ordinal: Option<i64>,
    floor: i64,
) -> Result<Vec<Pos>, ReadError> {
    let turn_ordinal = match after_ordinal {
        Some(ordinal) => Some(ordinal),
        None => ctx
            .conn
            .query_row(
                "SELECT ordinal FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?",
                params![ctx.session, ctx.epoch, turn_item_id],
                |r| r.get(0),
            )
            .optional()?,
    };
    let Some(turn_ordinal) = turn_ordinal else {
        return Ok(Vec::new());
    };
    let mut stmt = ctx.conn.prepare_cached(
        "SELECT sequence,sequence_index,ordinal FROM journal_items INDEXED BY journal_items_kind
         WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status' AND turn_item_id=?
           AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.providerFrame.provider') END)='orca'
           AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.providerFrame.kind') END)='reply-boundary'
           AND ordinal>=? AND ordinal<=? AND (sequence,sequence_index,ordinal)<(?,?,?)
           AND (?=0 OR sequence>?)
         ORDER BY ordinal DESC",
    )?;
    let rows = stmt.query_map(
        params![
            ctx.session,
            ctx.epoch,
            turn_item_id,
            turn_ordinal,
            before.ordinal,
            before.sequence,
            before.sequence_index,
            before.ordinal,
            floor,
            floor,
        ],
        |r| {
            Ok(Pos {
                sequence: r.get(0)?,
                sequence_index: r.get(1)?,
                ordinal: r.get(2)?,
            })
        },
    )?;
    Ok(rows.collect::<Result<_, _>>()?)
}

struct ItemStream {
    raw: bool,
    preds: Vec<String>,
    params: Vec<rusqlite::types::Value>,
    indexed_by: String,
    ascending: bool,
    single: bool,
    max_rows: Option<usize>,
    limit: usize,
    fetched: usize,
    after: Option<Pos>,
    buffered: VecDeque<(String, Pos)>,
    done: bool,
}

impl ItemStream {
    fn next(&mut self, ctx: &mut StatusContext<'_>) -> Result<Option<(Value, Pos)>, ReadError> {
        loop {
            if let Some((id, pos)) = self.buffered.pop_front() {
                if let Some(item) = ctx.item(&id)? {
                    return Ok(Some((item, pos)));
                }
                continue;
            }
            if self.done {
                return Ok(None);
            }
            self.fetch(ctx)?;
        }
    }

    fn fetch(&mut self, ctx: &StatusContext<'_>) -> Result<(), ReadError> {
        let page_limit = match self.max_rows {
            _ if self.single => 1,
            Some(max) => {
                if self.fetched == 0 {
                    self.limit = 1;
                }
                self.limit.min(max.saturating_sub(self.fetched))
            }
            None => self.limit,
        };
        if page_limit == 0 {
            self.done = true;
            return Ok(());
        }
        let mut preds = vec!["session_id=?", "epoch=?"];
        if !self.raw {
            preds.push("hidden=0");
        }
        preds.extend(self.preds.iter().map(String::as_str));
        let dir = if self.ascending { "ASC" } else { "DESC" };
        let cmp = if self.ascending { ">" } else { "<" };
        let order = if self.raw {
            format!("sequence {dir}, ordinal {dir}")
        } else {
            format!("sequence {dir}, sequence_index {dir}, ordinal {dir}")
        };
        let cursor = match self.after {
            Some(_) if self.raw => format!(" AND (sequence,ordinal){cmp}(?,?)"),
            Some(_) => format!(" AND (sequence,sequence_index,ordinal){cmp}(?,?,?)"),
            None => String::new(),
        };
        let sql = format!(
            "SELECT item_id, sequence, sequence_index, ordinal FROM journal_items {}
             WHERE {}{cursor} ORDER BY {order} LIMIT ?",
            self.indexed_by,
            preds.join(" AND ")
        );
        let mut p: Vec<rusqlite::types::Value> =
            vec![ctx.session.to_owned().into(), ctx.epoch.to_owned().into()];
        p.extend(self.params.iter().cloned());
        if let Some(after) = self.after {
            p.push(after.sequence.into());
            if !self.raw {
                p.push(after.sequence_index.into());
            }
            p.push(after.ordinal.into());
        }
        p.push((page_limit as i64).into());
        let mut stmt = ctx.conn.prepare_cached(&sql)?;
        let mut rows = stmt.query(rusqlite::params_from_iter(p))?;
        let mut count = 0usize;
        while let Some(r) = rows.next()? {
            let pos = Pos {
                sequence: r.get(1)?,
                sequence_index: r.get(2)?,
                ordinal: r.get(3)?,
            };
            self.buffered.push_back((r.get(0)?, pos));
            self.after = Some(pos);
            count += 1;
        }
        self.fetched += count;
        self.done = self.single
            || count < page_limit
            || self.max_rows.is_some_and(|max| self.fetched >= max);
        self.limit = (self.limit * 8).min(PAGE);
        Ok(())
    }
}

fn floor_stream(ctx: &StatusContext<'_>, preds: &[&str], floor: i64) -> ItemStream {
    let mut preds = preds.to_vec();
    let mut params = Vec::new();
    if floor > 0 {
        preds.push("sequence>?");
        params.push(floor.into());
    }
    ctx.item_stream(&preds, &params, "", false)
}

/// Merges newest-first streams, pulling from each only as far as the caller walks.
struct Newest {
    streams: Vec<ItemStream>,
    heads: Vec<Option<(Value, Pos)>>,
    taken: Option<usize>,
}

impl Newest {
    fn new(ctx: &mut StatusContext<'_>, mut streams: Vec<ItemStream>) -> Result<Self, ReadError> {
        let heads = streams
            .iter_mut()
            .map(|stream| stream.next(ctx))
            .collect::<Result<_, _>>()?;
        Ok(Self {
            streams,
            heads,
            taken: None,
        })
    }

    fn next(&mut self, ctx: &mut StatusContext<'_>) -> Result<Option<(Value, Pos)>, ReadError> {
        if let Some(index) = self.taken.take() {
            self.heads[index] = self.streams[index].next(ctx)?;
        }
        let mut winner: Option<(usize, Pos)> = None;
        for (index, head) in self.heads.iter().enumerate() {
            if let Some((_, pos)) = head {
                if winner.is_none_or(|(_, best)| pos.cmp_pos(best).is_gt()) {
                    winner = Some((index, *pos));
                }
            }
        }
        self.taken = winner.map(|(index, _)| index);
        Ok(self.taken.and_then(|index| self.heads[index].take()))
    }
}

fn is_command_row_ctx(
    ctx: &mut StatusContext<'_>,
    item: &Value,
    floor: i64,
) -> Result<bool, ReadError> {
    let body = &item["body"];
    if is_command_entry(body) {
        return Ok(true);
    }
    let Some(turn) = read_turn(body) else {
        return Ok(false);
    };
    let Some(uid) = turn["userItemId"].as_str() else {
        return Ok(false);
    };
    let Some(u) = ctx.displayed(uid)? else {
        return Ok(false);
    };
    Ok((floor == 0 || u["sequence"].as_i64().unwrap_or(0) > floor) && is_command_entry(&u["body"]))
}

fn status_request_from_item(
    ctx: &mut StatusContext<'_>,
    item: &Value,
    rejected: Option<&Value>,
    floor: i64,
) -> Result<Option<Value>, ReadError> {
    if !is_root_item(item) || is_command_row_ctx(ctx, item, floor)? {
        return Ok(None);
    }
    let b = &item["body"];
    if b["kind"].as_str() == Some("message") && b["role"].as_str() == Some("user") {
        if item["turnScope"]["kind"].as_str() == Some("turn") {
            return Ok(None);
        }
        if item["turnScope"]["kind"].as_str() == Some("unknown") {
            return Ok(Some(Value::Null));
        }
    }
    if let Some(turn) = read_turn(b) {
        let iid = item["itemId"].as_str().unwrap_or("");
        let steered = match ctx.steer_input(iid)? {
            Some(s) => {
                s["answeredInTurn"]["via"].as_str() == Some("steer")
                    && s["answeredInTurn"]["turnItemId"].as_str() == Some(iid)
                    && (floor == 0 || s["acceptedSequence"].as_i64().unwrap_or(0) > floor)
            }
            None => false,
        };
        let state = turn["state"].as_str().unwrap_or("");
        let outcome = turn_outcome(turn).map(|s| json!(s)).unwrap_or(Value::Null);
        let settled_at = if state == "running" {
            Value::Null
        } else {
            item.get("recoveredAt")
                .filter(|v| !v.is_null())
                .or_else(|| turn.get("completedAt").filter(|v| !v.is_null()))
                .or_else(|| item.get("observedAt"))
                .cloned()
                .unwrap_or(Value::Null)
        };
        let mut out = Map::new();
        out.insert("kind".to_owned(), json!("turn"));
        out.insert("id".to_owned(), turn["turnId"].clone());
        out.insert("turnState".to_owned(), json!(state));
        out.insert("outcome".to_owned(), outcome);
        if !settled_at.is_null() {
            out.insert("settledAt".to_owned(), settled_at);
        }
        if turn["userItemId"].as_str() == Some(iid) && !steered {
            out.insert("selfStarted".to_owned(), Value::Bool(true));
        }
        return Ok(Some(Value::Object(out)));
    }
    if let Some(rej) = rejected {
        if rej["dispatchState"].as_str() == Some("rejected")
            && rej["answeredInTurn"]["via"].as_str() != Some("steer")
            && classify_dispatch_rejection(rej).1 == Some("failure")
        {
            let settled = rej
                .get("resolvedAt")
                .filter(|v| !v.is_null())
                .or_else(|| rej.get("submittedAt"))
                .cloned()
                .unwrap_or(Value::Null);
            let mut out = Map::new();
            out.insert("kind".to_owned(), json!("refused-send"));
            out.insert("id".to_owned(), item["itemId"].clone());
            out.insert("turnState".to_owned(), Value::Null);
            out.insert("outcome".to_owned(), json!("failure"));
            if !settled.is_null() {
                out.insert("settledAt".to_owned(), settled);
            }
            return Ok(Some(Value::Object(out)));
        }
    }
    Ok(None)
}

fn newest_turn_completed_at(item: &Value) -> Option<Value> {
    read_turn(&item["body"])?
        .get("completedAt")
        .filter(|v| !v.is_null())
        .cloned()
}

fn read_turn_failure(
    ctx: &mut StatusContext<'_>,
    floor: i64,
    latest_request: &Value,
) -> Result<Option<Value>, ReadError> {
    if latest_request["kind"].as_str() == Some("refused-send") {
        let req_id = latest_request["id"].as_str().unwrap_or("");
        for s in ctx.status_inputs(None)? {
            if s["dispatchState"].as_str() == Some("rejected")
                && s["clientMessageId"].as_str().map(submission_key).as_deref() == Some(req_id)
            {
                return Ok(read_failure_fact(&s["rejection"]));
            }
        }
        return Ok(None);
    }
    let users = floor_stream(ctx, &["prompt=1"], floor);
    let failed = ctx.failed_items(floor)?;
    let mut newest = Newest::new(ctx, vec![users, failed])?;
    while let Some((it, _)) = newest.next(ctx)? {
        let iid = it["itemId"].as_str().unwrap_or("");
        let Some(d) = ctx.displayed(iid)? else {
            continue;
        };
        let b = &d["body"];
        if b["kind"].as_str() == Some("message") && b["role"].as_str() == Some("user") {
            return Ok(None);
        }
        if b["kind"].as_str() == Some("status")
            && b.get("failure").is_some_and(|f| !f.is_null())
            && b["failure"]["kind"].as_str() != Some("providerRetrying")
        {
            return Ok(read_failure_fact(&b["failure"]));
        }
    }
    Ok(None)
}

fn read_open_async_question(
    ctx: &mut StatusContext<'_>,
    floor: i64,
) -> Result<Option<Value>, ReadError> {
    let mut preds = vec!["root=1 AND message_role='assistant' AND command_entry=0 AND instr(payload_json,'request_user_input_async')>0".to_owned()];
    let mut p = Vec::new();
    if floor > 0 {
        preds.push("sequence>?".to_owned());
        p.push(floor.into());
    }
    let pref: Vec<&str> = preds.iter().map(String::as_str).collect();
    let mut candidates = ctx.item_stream(&pref, &p, "", false);
    let mut later: Vec<(Value, Option<Value>)> = Vec::new();
    let mut before: Option<Pos> = None;
    while let Some((cand, pos)) = candidates.next(ctx)? {
        let ciid = cand["itemId"].as_str().unwrap_or("");
        let Some(question) = ctx.displayed(ciid)? else {
            continue;
        };
        if !has_open_async_q_in_list(&[(question.clone(), None)]) {
            continue;
        }
        let mut upreds = vec![
            "prompt=1".to_owned(),
            "(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.from') END) IS NULL".to_owned(),
            "(sequence,sequence_index,ordinal)>(?,?,?)".to_owned(),
        ];
        let mut up: Vec<rusqlite::types::Value> = vec![
            pos.sequence.into(),
            pos.sequence_index.into(),
            pos.ordinal.into(),
        ];
        if floor > 0 {
            upreds.push("sequence>?".to_owned());
            up.push(floor.into());
        }
        if let Some(bf) = before {
            upreds.push("(sequence,sequence_index,ordinal)<(?,?,?)".to_owned());
            up.push(bf.sequence.into());
            up.push(bf.sequence_index.into());
            up.push(bf.ordinal.into());
        }
        let upref: Vec<&str> = upreds.iter().map(String::as_str).collect();
        let mut user_rows = ctx.item_stream(&upref, &up, "", true);
        let mut seg = Vec::new();
        while let Some((u, _)) = user_rows.next(ctx)? {
            let uiid = u["itemId"].as_str().unwrap_or("");
            let Some(disp) = ctx.displayed(uiid)? else {
                continue;
            };
            if !is_root_item(&disp) || is_command_entry(&disp["body"]) {
                continue;
            }
            let sub = ctx.input_for_item(uiid)?;
            if let Some(ref s) = sub {
                if s["dispatchState"].as_str() == Some("accepted") {
                    return Ok(None);
                }
            }
            seg.push((disp, sub));
        }
        seg.extend(later);
        later = seg;
        before = Some(pos);
        let mut full = Vec::with_capacity(1 + later.len());
        full.push((question, None));
        full.extend(later.iter().cloned());
        if let Some(open) = find_newest_open_async_q(&full) {
            return Ok(Some(open));
        }
    }
    Ok(None)
}

fn has_open_async_q_in_list(seq: &[(Value, Option<Value>)]) -> bool {
    find_newest_open_async_q(seq).is_some()
}

fn find_newest_open_async_q(seq: &[(Value, Option<Value>)]) -> Option<Value> {
    let mut contributors: Vec<(String, Vec<String>)> = Vec::new();
    let mut seen_calls = HashSet::new();
    for (item, sub) in seq {
        let b = &item["body"];
        if b["kind"].as_str() == Some("message") && b["role"].as_str() == Some("user") {
            let delivered = sub
                .as_ref()
                .is_none_or(|s| s["dispatchState"].as_str() == Some("accepted"));
            if delivered {
                contributors.clear();
                seen_calls.clear();
            }
        } else if b["kind"].as_str() == Some("status")
            && b.get("failure").is_some_and(|v| v.is_object())
        {
            contributors.clear();
            seen_calls.clear();
        }
        let Some(blocks) = b.get("blocks").and_then(Value::as_array) else {
            continue;
        };
        for blk in blocks {
            if blk["type"].as_str() == Some("tool-call")
                && blk["name"].as_str() == Some("request_user_input_async")
            {
                let cid = blk.get("callId").and_then(Value::as_str);
                if let Some(c) = cid {
                    if !seen_calls.insert(c.to_owned()) {
                        continue;
                    }
                }
                if let Some(qs) = blk["input"]["questions"].as_array() {
                    let titles: Vec<String> = qs
                        .iter()
                        .filter_map(|q| q["title"].as_str().map(str::to_owned))
                        .collect();
                    if !titles.is_empty() {
                        contributors
                            .push((item["itemId"].as_str().unwrap_or("").to_owned(), titles));
                    }
                }
            }
        }
    }
    let (iid, qs) = contributors.pop()?;
    let joined = qs.join("\n\n");
    let norm = joined.trim();
    let text = slice_utf16(norm, MAX_ASYNC_TEXT_LEN);
    Some(json!({ "itemId": iid, "text": text }))
}

// ---------- usage-limit-cut & orca-stop-cut ----------

fn read_usage_limit_cut(ctx: &mut StatusContext<'_>, floor: i64) -> Result<Value, ReadError> {
    let latest = latest_cut_turn(ctx, floor, None)?;
    usage_limit_cut_for_latest(ctx, &latest, floor)
}

fn usage_limit_cut_for_latest(
    ctx: &mut StatusContext<'_>,
    latest: &CutScan,
    floor: i64,
) -> Result<Value, ReadError> {
    let CutScan::Found {
        item,
        pos,
        lifecycle,
        verdict,
    } = latest
    else {
        return Ok(Value::Null);
    };
    Ok(usage_limit_cut_for_turn(ctx, item, *pos, lifecycle, verdict.as_deref(), floor, None)?.1)
}

fn read_usage_limit_cut_bounded(
    ctx: &mut StatusContext<'_>,
    max_rows: usize,
    floor: i64,
) -> Result<(bool, Value), ReadError> {
    let mut remaining = max_rows;
    let mut budget = Some(&mut remaining);
    let latest = latest_cut_turn(ctx, floor, budget.as_deref_mut())?;
    match latest {
        CutScan::Found {
            item,
            pos,
            lifecycle,
            verdict,
        } => usage_limit_cut_for_turn(
            ctx,
            &item,
            pos,
            &lifecycle,
            verdict.as_deref(),
            floor,
            budget,
        ),
        CutScan::Bounded => Ok((true, Value::Null)),
        CutScan::None | CutScan::User { .. } => Ok((false, Value::Null)),
    }
}

enum CutScan {
    User {
        item: Value,
        pos: Pos,
    },
    Found {
        item: Value,
        pos: Pos,
        lifecycle: Value,
        verdict: Option<String>,
    },
    None,
    Bounded,
}

fn consume_cut_row(budget: &mut Option<&mut usize>) -> bool {
    match budget {
        None => true,
        Some(rem) if **rem > 0 => {
            **rem -= 1;
            true
        }
        _ => false,
    }
}

fn latest_cut_turn(
    ctx: &mut StatusContext<'_>,
    floor: i64,
    mut budget: Option<&mut usize>,
) -> Result<CutScan, ReadError> {
    if budget.as_ref().is_some_and(|r| **r == 0) {
        return Ok(CutScan::Bounded);
    }
    let pend_sql = if floor > 0 {
        "SELECT 1 FROM journal_submission_attempts WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state='pending' AND COALESCE(accepted_sequence,0)>? LIMIT 1"
    } else {
        "SELECT 1 FROM journal_submission_attempts WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state='pending' LIMIT 1"
    };
    let has_pending = if floor > 0 {
        ctx.conn
            .query_row(pend_sql, params![ctx.session, ctx.epoch, floor], |_| Ok(()))
            .optional()?
            .is_some()
    } else {
        ctx.conn
            .query_row(pend_sql, params![ctx.session, ctx.epoch], |_| Ok(()))
            .optional()?
            .is_some()
    };
    if has_pending {
        return Ok(CutScan::None);
    }
    scan_cut_boundary(ctx, floor, None, None, budget.take())
}

fn scan_cut_boundary(
    ctx: &mut StatusContext<'_>,
    floor: i64,
    before: Option<Pos>,
    opener: Option<(&str, &str)>,
    mut budget: Option<&mut usize>,
) -> Result<CutScan, ReadError> {
    let max_rows = budget.as_ref().map(|b| **b);
    let idx = if index_exists(ctx.conn, "journal_items_root_turn_position")? {
        "INDEXED BY journal_items_root_turn_position"
    } else {
        "INDEXED BY journal_items_status_turn"
    };
    let mut turn_predicates = vec!["turn_id IS NOT NULL", "root=1"];
    let mut user_predicates = vec!["prompt=1"];
    let mut arguments: Vec<rusqlite::types::Value> = Vec::new();
    if floor > 0 {
        turn_predicates.push("sequence>?");
        user_predicates.push("sequence>?");
        arguments.push(floor.into());
    }
    if let Some(before) = before {
        let range = "(sequence,sequence_index,ordinal)<(?,?,?)";
        turn_predicates.push(range);
        user_predicates.push(range);
        arguments.extend([
            before.sequence.into(),
            before.sequence_index.into(),
            before.ordinal.into(),
        ]);
    }
    let turns = ctx.select_items(
        false,
        &turn_predicates,
        &arguments,
        idx,
        false,
        false,
        max_rows,
    )?;
    let users = ctx.select_items(
        false,
        &user_predicates,
        &arguments,
        "",
        false,
        false,
        max_rows,
    )?;
    let mut ti = turns.into_iter();
    let mut ui = users.into_iter();
    let pull = |it: &mut std::vec::IntoIter<(Value, Pos)>,
                b: &mut Option<&mut usize>|
     -> Result<Option<(Value, Pos)>, bool> {
        if !consume_cut_row(b) {
            return Err(true);
        }
        Ok(it.next())
    };
    let mut t = match pull(&mut ti, &mut budget) {
        Ok(v) => v,
        Err(_) => return Ok(CutScan::Bounded),
    };
    let mut u = match pull(&mut ui, &mut budget) {
        Ok(v) => v,
        Err(_) => return Ok(CutScan::Bounded),
    };
    while t.is_some() || u.is_some() {
        let use_turn = match (&t, &u) {
            (Some(tv), Some(uv)) => tv.1.cmp_pos(uv.1) != std::cmp::Ordering::Less,
            (Some(_), None) => true,
            _ => false,
        };
        let (cand_it, cand_pos) = if use_turn {
            t.as_ref().unwrap().clone()
        } else {
            u.as_ref().unwrap().clone()
        };
        let non_req = is_command_row_ctx(ctx, &cand_it, floor)?
            || (cand_it["body"]["kind"].as_str() == Some("message")
                && cand_it["body"]["role"].as_str() == Some("user")
                && cand_it["turnScope"]["kind"].as_str() == Some("turn"));
        let returned_to_card = cand_it["body"]["kind"].as_str() == Some("message")
            && cand_it["body"]["role"].as_str() == Some("user")
            && ctx
                .input_for_item(cand_it["itemId"].as_str().unwrap_or(""))?
                .is_some_and(|s| {
                    s["dispatchState"].as_str() == Some("rejected")
                        && s["queuedMessageId"].is_string()
                        && s["rejection"]["kind"].as_str() == Some("hostRestarted")
                });
        let is_user = cand_it["body"]["kind"].as_str() == Some("message")
            && cand_it["body"]["role"].as_str() == Some("user");
        let turn_opt = read_turn(&cand_it["body"]);
        let skip = non_req
            || returned_to_card
            || opener.is_some_and(|(a, b)| cand_it["itemId"] == a || cand_it["itemId"] == b)
            || (!is_user && turn_opt.is_none());
        if !skip {
            if is_user {
                return Ok(CutScan::User {
                    item: cand_it,
                    pos: cand_pos,
                });
            }
            let lc = turn_opt.unwrap().clone();
            let verdict = turn_verdict(lc["state"].as_str().unwrap_or(""), turn_outcome(&lc))
                .map(str::to_owned);
            return Ok(CutScan::Found {
                item: cand_it,
                pos: cand_pos,
                lifecycle: lc,
                verdict,
            });
        }
        let next = if use_turn {
            pull(&mut ti, &mut budget)
        } else {
            pull(&mut ui, &mut budget)
        };
        match next {
            Ok(v) => {
                if use_turn {
                    t = v;
                } else {
                    u = v;
                }
            }
            Err(_) => return Ok(CutScan::Bounded),
        }
    }
    Ok(CutScan::None)
}

struct SignedOutOpener {
    input: Value,
    tag: String,
    opener_id: String,
    submission: String,
    at: i64,
    fence: Option<i64>,
}

fn signed_out_opener(
    ctx: &mut StatusContext<'_>,
    boundary: &CutScan,
) -> Result<Option<SignedOutOpener>, ReadError> {
    let (opener_id, input, at, fence) = match boundary {
        CutScan::User { item, .. } => {
            let opener_id = item["itemId"].as_str().unwrap_or_default();
            let Some(input) = ctx.input_for_item(opener_id)? else {
                return Ok(None);
            };
            if input["dispatchState"] != "rejected"
                || !read_failure_fact(&input["rejection"])
                    .is_some_and(|fact| fact["kind"] == "notSignedIn")
            {
                return Ok(None);
            }
            let at = input["resolvedAt"]
                .as_i64()
                .or_else(|| input["submittedAt"].as_i64());
            let fence = input["fence"].as_i64();
            (opener_id, input, at, fence)
        }
        CutScan::Found {
            item,
            lifecycle,
            verdict,
            ..
        } if verdict.as_deref() == Some("failure") => {
            let turn_id = item["itemId"].as_str().unwrap_or_default();
            let Some(opener_id) = lifecycle["userItemId"].as_str() else {
                return Ok(None);
            };
            let signed_out = ctx
                .conn
                .prepare_cached(
                    "SELECT 1 FROM journal_items INDEXED BY journal_items_stop_turn
                 WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status'
                   AND turn_item_id=? AND signed_out=1 LIMIT 1",
                )?
                .query_row(params![ctx.session, ctx.epoch, turn_id], |_| Ok(()))
                .optional()?
                .is_some();
            if !signed_out {
                return Ok(None);
            }
            let alias: Option<String> = ctx.conn.prepare_cached(
                "SELECT item_id FROM journal_item_aliases WHERE session_id=? AND epoch=? AND provider_item_id=?",
            )?.query_row(params![ctx.session, ctx.epoch, opener_id], |row| row.get(0)).optional()?;
            let Some(input) = ctx.input_for_item(alias.as_deref().unwrap_or(opener_id))? else {
                return Ok(None);
            };
            let at = item["recoveredAt"]
                .as_i64()
                .or_else(|| lifecycle["completedAt"].as_i64())
                .or_else(|| input["submittedAt"].as_i64());
            let fence = ctx.item_fence(turn_id)?.or_else(|| input["fence"].as_i64());
            (opener_id, input, at, fence)
        }
        _ => return Ok(None),
    };
    let cid = input["clientMessageId"].as_str().unwrap_or_default();
    let bytes = cid.as_bytes();
    let Some(at) = at else { return Ok(None) };
    if input["origin"] != "host"
        || bytes.len() != 46
        || bytes[13] != b'-'
        || !bytes[..13].iter().all(u8::is_ascii_digit)
        || !bytes[14..]
            .iter()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    {
        return Ok(None);
    }
    Ok(Some(SignedOutOpener {
        tag: cid[14..30].to_owned(),
        submission: submission_key(cid),
        input,
        opener_id: opener_id.to_owned(),
        at,
        fence,
    }))
}

fn read_signed_out_continue(
    ctx: &mut StatusContext<'_>,
    latest: CutScan,
) -> Result<Value, ReadError> {
    let Some(head) = signed_out_opener(ctx, &latest)? else {
        return Ok(Value::Null);
    };
    let (CutScan::User { pos, .. } | CutScan::Found { pos, .. }) = latest else {
        return Ok(Value::Null);
    };
    let mut before = pos;
    let mut opener = (head.opener_id.clone(), head.submission.clone());
    let continuation = &head.input["usageLimitContinuation"];
    let tag =
        |id: &str, reset| sha256_hex(json!([id, reset]).to_string().as_bytes())[..16].to_owned();
    for _ in 0..USAGE_LIMIT_CHAIN_LIMIT {
        let previous = scan_cut_boundary(ctx, 0, Some(before), Some((&opener.0, &opener.1)), None)?;
        let previous_pos = match &previous {
            CutScan::Found {
                item,
                pos,
                lifecycle,
                ..
            } => {
                let id = item["itemId"].as_str().unwrap_or_default();
                if let Some(limit) = turn_usage_limit(ctx, id, 0, Some((*pos, before)))? {
                    let reset = limit["resetsAt"].as_i64().or_else(|| {
                        (continuation["resetFromSwitch"] == true
                            && continuation["turnItemId"] == id)
                            .then(|| continuation["resetsAt"].as_i64())
                            .flatten()
                    });
                    if !reset.is_some_and(|reset| tag(id, reset) == head.tag) {
                        return Ok(Value::Null);
                    }
                    let mut result = json!({
                        "turnItemId": id,
                        "chain": read_usage_limit_chain(ctx, id, *pos, None)?.1,
                        "signedOut": {"at": head.at}
                    });
                    if let Some(fence) = head.fence {
                        result["signedOut"]["fence"] = json!(fence);
                    }
                    if let Some(fence) = ctx.item_fence(id)? {
                        result["fence"] = json!(fence);
                    }
                    if let Some(reset) = limit["resetsAt"].as_i64() {
                        result["resetsAt"] = json!(reset);
                    }
                    if let Some(end) = item["recoveredAt"]
                        .as_i64()
                        .or_else(|| lifecycle["completedAt"].as_i64())
                    {
                        result["turnEndedAt"] = json!(end);
                    }
                    return Ok(result);
                }
                *pos
            }
            CutScan::User { pos, .. } => *pos,
            _ => return Ok(Value::Null),
        };
        let Some(prior) = signed_out_opener(ctx, &previous)? else {
            return Ok(Value::Null);
        };
        let prior_continuation = &prior.input["usageLimitContinuation"];
        let same_switch_cut = continuation["resetFromSwitch"] == true
            && prior_continuation["resetFromSwitch"] == true
            && continuation["turnItemId"] == prior_continuation["turnItemId"]
            && prior_continuation["turnItemId"]
                .as_str()
                .zip(prior_continuation["resetsAt"].as_i64())
                .is_some_and(|(id, reset)| tag(id, reset) == prior.tag);
        if prior.tag != head.tag && !same_switch_cut {
            return Ok(Value::Null);
        }
        before = previous_pos;
        opener = (prior.opener_id, prior.submission);
    }
    Ok(Value::Null)
}

fn turn_usage_limit(
    ctx: &mut StatusContext<'_>,
    turn_item_id: &str,
    floor: i64,
    between: Option<(Pos, Pos)>,
) -> Result<Option<Value>, ReadError> {
    let idx = if index_exists(ctx.conn, "journal_items_usage_limit_status")? {
        "INDEXED BY journal_items_usage_limit_status"
    } else {
        "INDEXED BY journal_items_stop_turn"
    };
    let mut p: Vec<rusqlite::types::Value> = vec![
        ctx.session.to_owned().into(),
        ctx.epoch.to_owned().into(),
        turn_item_id.to_owned().into(),
    ];
    let range_sql = if let Some((after, before)) = between {
        p.push(after.sequence.into());
        p.push(after.sequence_index.into());
        p.push(after.ordinal.into());
        p.push(before.sequence.into());
        p.push(before.sequence_index.into());
        p.push(before.ordinal.into());
        "AND (sequence,sequence_index,ordinal)>(?,?,?) AND (sequence,sequence_index,ordinal)<(?,?,?)"
    } else if floor > 0 {
        p.push(floor.into());
        "AND sequence>?"
    } else {
        ""
    };
    let sql = format!(
        "SELECT item_id FROM journal_items {idx}
         WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status'
           AND turn_item_id=? AND turn_item_id IS NOT NULL
           AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.failure.kind') END)='usageLimitReached'
           {range_sql}
         ORDER BY sequence ASC, sequence_index ASC, ordinal ASC LIMIT 1"
    );
    let iid: Option<String> = ctx
        .conn
        .prepare_cached(&sql)?
        .query_row(rusqlite::params_from_iter(p), |r| r.get(0))
        .optional()?;
    let Some(id) = iid else { return Ok(None) };
    let item = if between.is_some() {
        ctx.item(&id)?
    } else {
        ctx.displayed(&id)?
    };
    Ok(item.and_then(|it| usage_limit_of_row(&it)))
}

fn usage_limit_of_row(item: &Value) -> Option<Value> {
    if !is_root_item(item) || item["body"]["kind"].as_str() != Some("status") {
        return None;
    }
    let fact = read_failure_fact(&item["body"]["failure"])?;
    if fact["kind"].as_str() != Some("usageLimitReached") {
        return None;
    }
    Some(
        fact.get("usageLimit")
            .filter(|v| v.is_object())
            .cloned()
            .unwrap_or_else(|| json!({})),
    )
}

fn usage_limit_cut_for_turn(
    ctx: &mut StatusContext<'_>,
    latest_item: &Value,
    pos: Pos,
    lifecycle: &Value,
    verdict: Option<&str>,
    floor: i64,
    mut budget: Option<&mut usize>,
) -> Result<(bool, Value), ReadError> {
    if verdict != Some("failure") {
        return Ok((false, Value::Null));
    }
    if !consume_cut_row(&mut budget) {
        return Ok((true, Value::Null));
    }
    let tid = latest_item["itemId"].as_str().unwrap_or("");
    let Some(limit) = turn_usage_limit(ctx, tid, floor, None)? else {
        return Ok((false, Value::Null));
    };
    let (bounded, chain) = read_usage_limit_chain(ctx, tid, pos, budget)?;
    if bounded {
        return Ok((true, Value::Null));
    }
    let fence = ctx.item_fence(tid)?;
    let resets_at = limit.get("resetsAt").filter(|v| !v.is_null()).cloned();
    let ended_at = latest_item
        .get("recoveredAt")
        .filter(|v| !v.is_null())
        .or_else(|| lifecycle.get("completedAt").filter(|v| !v.is_null()))
        .cloned();
    let mut obj = Map::new();
    obj.insert("turnItemId".to_owned(), json!(tid));
    obj.insert("chain".to_owned(), json!(chain));
    if let Some(f) = fence {
        obj.insert("fence".to_owned(), json!(f));
    }
    if let Some(ra) = resets_at {
        obj.insert("resetsAt".to_owned(), ra);
    }
    if let Some(ea) = ended_at {
        obj.insert("turnEndedAt".to_owned(), ea);
    }
    Ok((false, Value::Object(obj)))
}

fn read_usage_limit_chain(
    ctx: &mut StatusContext<'_>,
    turn_item_id: &str,
    init_pos: Pos,
    mut budget: Option<&mut usize>,
) -> Result<(bool, usize), ReadError> {
    let mut current = ctx.displayed(turn_item_id)?;
    let mut cur_pos = init_pos;
    let mut chain = 0usize;
    let mut input_bound = MAX_SAFE_INT;
    while let Some(cur_item) = current {
        if chain >= USAGE_LIMIT_CHAIN_LIMIT {
            break;
        }
        let Some(uid) = read_turn(&cur_item["body"]).and_then(|t| t["userItemId"].as_str()) else {
            break;
        };
        let alias: Option<String> = ctx
            .conn
            .query_row(
                "SELECT item_id FROM journal_item_aliases WHERE session_id=? AND epoch=? AND provider_item_id=?",
                params![ctx.session, ctx.epoch, uid],
                |r| r.get(0),
            )
            .optional()?;
        let input_opt = ctx.input_for_item(alias.as_deref().unwrap_or(uid))?;
        let Some(input) = input_opt else { break };
        let cid = input["clientMessageId"].as_str().unwrap_or("");
        let ordinal = ctx.input_ordinal(cid)?.unwrap_or(MAX_SAFE_INT);
        let tag = if input["origin"].as_str() == Some("host") && cid.len() == 46 {
            let bytes = cid.as_bytes();
            if bytes[13] == b'-'
                && bytes[..13].iter().all(u8::is_ascii_digit)
                && bytes[14..]
                    .iter()
                    .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
            {
                Some(&cid[14..30])
            } else {
                None
            }
        } else {
            None
        };
        let Some(tag_str) = tag else { break };
        if ordinal >= input_bound {
            break;
        }
        let max_rows = budget.as_ref().map(|b| **b);
        let idx = if index_exists(ctx.conn, "journal_items_root_turn_position")? {
            "INDEXED BY journal_items_root_turn_position"
        } else {
            "INDEXED BY journal_items_status_turn"
        };
        let bp_p = [
            cur_pos.sequence.into(),
            cur_pos.sequence_index.into(),
            cur_pos.ordinal.into(),
        ];
        let turns = ctx.select_items(
            false,
            &[
                "turn_id IS NOT NULL",
                "root=1",
                "(sequence,sequence_index,ordinal)<(?,?,?)",
            ],
            &bp_p,
            idx,
            false,
            false,
            max_rows,
        )?;
        let users = ctx.select_items(
            false,
            &["prompt=1", "(sequence,sequence_index,ordinal)<(?,?,?)"],
            &bp_p,
            "",
            false,
            false,
            max_rows,
        )?;
        let opener_a = uid;
        let opener_b = submission_key(cid);
        let mut ti = turns.into_iter();
        let mut ui = users.into_iter();
        let mut prev_found: Option<(Value, Pos)> = None;
        let pull = |it: &mut std::vec::IntoIter<(Value, Pos)>,
                    b: &mut Option<&mut usize>|
         -> Result<Option<(Value, Pos)>, bool> {
            if !consume_cut_row(b) {
                return Err(true);
            }
            Ok(it.next())
        };
        let mut t = match pull(&mut ti, &mut budget) {
            Ok(v) => v,
            Err(_) => return Ok((true, chain)),
        };
        let mut u = match pull(&mut ui, &mut budget) {
            Ok(v) => v,
            Err(_) => return Ok((true, chain)),
        };
        while t.is_some() || u.is_some() {
            let use_turn = match (&t, &u) {
                (Some(tv), Some(uv)) => tv.1.cmp_pos(uv.1) != std::cmp::Ordering::Less,
                (Some(_), None) => true,
                _ => false,
            };
            let (cand_it, cand_pos) = if use_turn {
                t.as_ref().unwrap().clone()
            } else {
                u.as_ref().unwrap().clone()
            };
            let ciid = cand_it["itemId"].as_str().unwrap_or("");
            let skip =
                ciid == opener_a || ciid == opener_b || is_command_row_ctx(ctx, &cand_it, 0)?;
            if !skip {
                prev_found = Some((cand_it, cand_pos));
                break;
            }
            let next = if use_turn {
                pull(&mut ti, &mut budget)
            } else {
                pull(&mut ui, &mut budget)
            };
            match next {
                Ok(v) => {
                    if use_turn {
                        t = v;
                    } else {
                        u = v;
                    }
                }
                Err(_) => return Ok((true, chain)),
            }
        }
        let Some((prev_it, prev_pos)) = prev_found else {
            break;
        };
        if read_turn(&prev_it["body"]).is_none() {
            break;
        }
        if !consume_cut_row(&mut budget) {
            return Ok((true, chain));
        }
        let prev_id = prev_it["itemId"].as_str().unwrap_or("");
        let Some(limit) = turn_usage_limit(ctx, prev_id, 0, Some((prev_pos, cur_pos)))? else {
            break;
        };
        let Some(reset) = limit.get("resetsAt").and_then(Value::as_i64) else {
            break;
        };
        let expected_tag = &sha256_hex(json!([prev_id, reset]).to_string().as_bytes())[..16];
        if expected_tag != tag_str {
            break;
        }
        chain += 1;
        current = Some(prev_it);
        cur_pos = prev_pos;
        input_bound = ordinal;
    }
    Ok((false, chain))
}

fn read_orca_stop_cut(ctx: &mut StatusContext<'_>, floor: i64) -> Result<Value, ReadError> {
    let latest = latest_cut_turn(ctx, floor, None)?;
    let CutScan::Found { item, verdict, .. } = latest else {
        return Ok(Value::Null);
    };
    if verdict.as_deref() != Some("interruption") {
        return Ok(Value::Null);
    }
    let tid = item["itemId"].as_str().unwrap_or("");
    let mut preds = vec!["kind='status' AND turn_item_id=?".to_owned()];
    let mut p: Vec<rusqlite::types::Value> = vec![tid.to_owned().into()];
    if floor > 0 {
        preds.push("sequence>?".to_owned());
        p.push(floor.into());
    }
    let pref: Vec<&str> = preds.iter().map(String::as_str).collect();
    for (st, _) in ctx.select_items(false, &pref, &p, "", true, false, None)? {
        let siid = st["itemId"].as_str().unwrap_or("");
        if let Some(d) = ctx.displayed(siid)? {
            if let Some(cause) = d["body"]["orcaStop"]["cause"].as_str() {
                if matches!(cause, "update" | "quit" | "crash" | "reboot") {
                    return Ok(json!({ "turnItemId": tid, "cause": cause }));
                }
            }
        }
    }
    Ok(Value::Null)
}

// ---------- small text/field helpers ----------

fn normalize_optional_field(val: &str, max_len: usize) -> Option<String> {
    let trimmed = collapse_single_line(val, max_len);
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

fn normalize_prompt_field(val: &str) -> String {
    if val.starts_with("You're a new bot") {
        return BOT_CREATED_STATUS_LABEL.to_owned();
    }
    if val.starts_with("[Orca: your owner just handed you the workspace ") {
        if let Some(after) = val.split_once("To:\n") {
            let first = after.1.lines().next().unwrap_or("").trim();
            if !first.is_empty() {
                return collapse_single_line(first, MAX_FIELD_LEN);
            }
        }
    }
    collapse_single_line(val, MAX_FIELD_LEN)
}

fn collapse_single_line(val: &str, max_len: usize) -> String {
    let mut out = String::new();
    let mut prev_space = true;
    for ch in val.chars() {
        if ch.is_whitespace() {
            if !prev_space && out.encode_utf16().count() < max_len {
                out.push(' ');
                prev_space = true;
            }
        } else {
            let need = ch.len_utf16();
            if out.encode_utf16().count() + need > max_len {
                break;
            }
            out.push(ch);
            prev_space = false;
        }
    }
    out.trim_end().to_owned()
}

fn describe_tool_input(input: &Value) -> String {
    let parsed_val;
    let norm = if let Some(s) = input.as_str() {
        let first = s.trim_start().chars().next();
        if matches!(first, Some('{' | '[')) {
            if let Ok(v) = serde_json::from_str::<Value>(s) {
                parsed_val = v;
                &parsed_val
            } else {
                input
            }
        } else {
            input
        }
    } else {
        input
    };
    if let Some(obj) = norm.as_object() {
        let path = obj
            .get("file_path")
            .or_else(|| obj.get("filePath"))
            .or_else(|| obj.get("path"))
            .or_else(|| obj.get("notebook_path"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());
        if let Some(p) = path {
            return p.to_owned();
        }
        for key in [
            "query",
            "pattern",
            "directory",
            "command",
            "cmd",
            "url",
            "description",
        ] {
            if let Some(v) = obj.get(key).and_then(Value::as_str) {
                if !v.trim().is_empty() {
                    return collapse_single_line(v, MAX_TOOL_INPUT_LEN);
                }
            }
        }
    }
    if let Some(s) = norm.as_str() {
        return collapse_single_line(s, MAX_TOOL_INPUT_LEN);
    }
    if norm.is_null() {
        return String::new();
    }
    collapse_single_line(&norm.to_string(), MAX_TOOL_INPUT_LEN)
}

fn root_assistant_prose(item: &Value) -> String {
    if !is_root_item(item) || codex_browser_completion_title(item) {
        return String::new();
    }
    let b = &item["body"];
    if b["kind"].as_str() != Some("message") || b["role"].as_str() != Some("assistant") {
        return String::new();
    }
    let Some(blocks) = b.get("blocks").and_then(Value::as_array) else {
        return String::new();
    };
    let texts: Vec<&str> = blocks
        .iter()
        .filter(|blk| blk["type"].as_str() == Some("text"))
        .filter_map(|blk| blk["text"].as_str())
        .collect();
    texts.join("\n")
}

fn codex_browser_completion_title(item: &Value) -> bool {
    item["body"]["kind"].as_str() == Some("message")
        && item["body"]["providerFrame"]["provider"].as_str() == Some("codex")
        && item["body"]["providerFrame"]["kind"].as_str() == Some("browser/completion")
}

#[cfg(test)]
mod tests {
    use super::newest_turn_completed_at;
    use serde_json::json;

    #[test]
    fn completion_time_comes_from_the_turn_body() {
        let turn = json!({"body": {"kind": "turn", "completedAt": 42}});
        assert_eq!(newest_turn_completed_at(&turn), Some(json!(42)));
        let status = json!({"body": {"kind": "status", "turnLifecycle": {"completedAt": 7}}});
        assert_eq!(newest_turn_completed_at(&status), Some(json!(7)));
        let open = json!({"body": {"kind": "turn", "completedAt": null}});
        assert_eq!(newest_turn_completed_at(&open), None);
        let clear = json!({"body": {"kind": "status", "contextClear": true}});
        assert_eq!(newest_turn_completed_at(&clear), None);
    }
}
