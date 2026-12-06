use crate::database_read::req_str;
use crate::ipc::ReadError;
use crate::journal_item::{
    has_stored_output, hydrate_item_output, hydrate_item_owner, hydrate_text_tail, parse_item_key,
    provider_key_part, read_journal_domain_stop_states, resolve_journal_domain_display,
    submission_key, AGENT_SESSION_ITEM_WIRE_VERSION, JOURNAL_COMPRESSED_WIRE_VERSION,
};
use crate::journal_rules::{is_queued_submission, is_root_item, parse_json_str, read_turn};
use crate::point_items::read_fork_boundary;
use rusqlite::{params, types::ValueRef, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::time::Instant;

const MAX_ROWS: usize = 64;
const MAX_BYTES: usize = 1024 * 1024;
const MAX_SAFE_INT: i64 = 9_007_199_254_740_991;
const TIME_BUDGET_MS: u128 = 8;

pub struct ForkSession {
    pub id: i64,
    pub preparation: ForkPreparation,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PrepPhase {
    Submissions,
    Headers,
    Members,
    Kept,
    Capture,
    Closed,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PresPhase {
    Closure,
    Notices,
    Output,
    Done,
}

struct ForkOutput {
    rank: i64,
    mapped: String,
    item: Value,
    bytes: usize,
}

struct ClosureParent {
    rowid: i64,
    id: String,
    after: Option<String>,
}

struct ForkCapture {
    session_id: String,
    epoch: String,
    source_thread_id: Option<String>,
    child_thread_id: Option<String>,
    end: i64,
    after: i64,
    edges: Vec<(String, String)>,
}

struct ForkPresentation {
    source_thread_id: Option<String>,
    phase: PresPhase,
    after: i64,
    count: usize,
    last_item_id: Option<String>,
    pending_output: Option<ForkOutput>,
    closure_parent: Option<ClosureParent>,
}

pub struct ForkPreparation {
    session_id: String,
    epoch: String,
    source_thread_id: Option<String>,
    child_thread_id: Option<String>,
    phase: PrepPhase,
    presentation: Option<ForkPresentation>,
    capture_state: Option<ForkCapture>,
    source_open: bool,
    floor: i64,
    next_item_id: Option<String>,
    position: (i64, i64, i64),
    after: i64,
    end: i64,
}

impl ForkPreparation {
    pub fn new(conn: &Connection, input: &Value) -> Result<Self, ReadError> {
        if !conn.is_autocommit() {
            return Err(ReadError::Message(
                "fork preparation requires an exclusively reserved reader".to_owned(),
            ));
        }
        let proof = &input["source"];
        let session_id = req_str(proof, "sessionId")?.to_owned();
        let source_thread_id = input["sourceThreadId"].as_str().map(str::to_owned);
        let child_thread_id = input["childThreadId"].as_str().map(str::to_owned);

        let mut prep = Self {
            session_id,
            epoch: String::new(),
            source_thread_id,
            child_thread_id,
            phase: PrepPhase::Submissions,
            presentation: None,
            capture_state: None,
            source_open: false,
            floor: 0,
            next_item_id: None,
            position: (0, 0, 0),
            after: -1,
            end: MAX_SAFE_INT,
        };

        let init: Result<(), ReadError> = (|| {
            create_fork_workspace(conn)?;
            conn.execute_batch("BEGIN")?;
            prep.source_open = true;
            let (epoch, next_item_id) = validate_fork_source(conn, proof)?;
            prep.epoch = epoch;
            prep.next_item_id = next_item_id;
            let floor: i64 = conn.query_row(
                "SELECT COALESCE(MAX(sequence),0) FROM journal_items INDEXED BY journal_items_context_clear
                 WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1",
                params![prep.session_id, prep.epoch],
                |r| r.get(0),
            )?;
            prep.floor = floor;
            Ok(())
        })();

        if let Err(err) = init {
            prep.abort(conn);
            return Err(err);
        }
        Ok(prep)
    }

    pub fn next(&mut self, conn: &Connection) -> Result<Value, ReadError> {
        if self.phase == PrepPhase::Closed {
            return Err(ReadError::Message("fork preparation is closed".to_owned()));
        }
        let step: Result<Value, ReadError> = if let Some(pres) = &mut self.presentation {
            if self.source_open || !conn.is_autocommit() {
                Err(ReadError::Message(
                    "fork presentation requires a released source snapshot".to_owned(),
                ))
            } else {
                conn.execute_batch("SAVEPOINT fork_presentation")?;
                let res = pres.next(conn);
                match res {
                    Ok(v) => {
                        conn.execute_batch("RELEASE fork_presentation")?;
                        Ok(v)
                    }
                    Err(e) => Err(e),
                }
            }
        } else {
            self.capture(conn)
        };
        if let Err(err) = step {
            self.abort(conn);
            return Err(err);
        }
        step
    }

    pub fn close(&mut self, conn: &Connection) -> Result<(), ReadError> {
        let res: Result<(), ReadError> = (|| {
            if !conn.is_autocommit() {
                conn.execute_batch("ROLLBACK")?;
            }
            conn.execute_batch(
                "DROP TABLE IF EXISTS temp.fork_headers; DROP TABLE IF EXISTS temp.fork_aliases;
                 DROP TABLE IF EXISTS temp.fork_kept; DROP TABLE IF EXISTS temp.fork_bodies;
                 DROP TABLE IF EXISTS temp.fork_edges; DROP TABLE IF EXISTS temp.fork_omitted;
                 DROP TABLE IF EXISTS temp.fork_work",
            )?;
            Ok(())
        })();
        self.source_open = false;
        self.capture_state = None;
        self.presentation = None;
        self.phase = PrepPhase::Closed;
        res
    }

    fn abort(&mut self, conn: &Connection) {
        let _ = self.close(conn);
    }

    fn capture(&mut self, conn: &Connection) -> Result<Value, ReadError> {
        let start = Instant::now();
        let mut units = 0usize;
        let mut bytes = 0usize;
        let under_budget = |u: usize, b: usize| -> bool {
            u < MAX_ROWS
                && b < MAX_BYTES
                && (u == 0 || start.elapsed().as_millis() < TIME_BUDGET_MS)
        };

        while under_budget(units, bytes) {
            match self.phase {
                PrepPhase::Submissions => {
                    let rem = (MAX_ROWS - units) as i64;
                    let mut stmt = conn.prepare_cached(
                        "SELECT ordinal,payload_json FROM journal_submission_attempts
                         WHERE session_id=? AND epoch=? AND current=1 AND ordinal>? AND (?=0 OR accepted_sequence>?)
                         ORDER BY ordinal LIMIT ?",
                    )?;
                    let rows: Vec<(i64, String)> = stmt
                        .query_map(
                            params![
                                self.session_id,
                                self.epoch,
                                self.after,
                                self.floor,
                                self.floor,
                                rem
                            ],
                            |r| Ok((r.get(0)?, r.get(1)?)),
                        )?
                        .collect::<rusqlite::Result<_>>()?;
                    let mut exhausted = true;
                    let mut ins_alias = conn
                        .prepare_cached("INSERT OR REPLACE INTO temp.fork_aliases VALUES(?,?)")?;
                    let mut ins_omit = conn
                        .prepare_cached("INSERT OR IGNORE INTO temp.fork_omitted(id) VALUES(?)")?;
                    for (ordinal, raw) in rows {
                        let submission = parse_json_str(&raw)?;
                        let cid = submission["clientMessageId"].as_str().unwrap_or("");
                        let item_id = submission_key(cid);
                        let (provider_key, omit) = rewind_key_for_submission(&submission, &item_id);
                        ins_alias.execute(params![item_id, provider_key])?;
                        if omit {
                            ins_omit.execute(params![item_id])?;
                        }
                        self.after = ordinal;
                        units += 1;
                        bytes += 8 + raw.len();
                        if !under_budget(units, bytes) {
                            exhausted = false;
                            break;
                        }
                    }
                    if exhausted {
                        self.phase = PrepPhase::Headers;
                        self.after = 0;
                    }
                }
                PrepPhase::Headers => {
                    let rem = (MAX_ROWS - units) as i64;
                    let mut stmt = conn.prepare_cached(
                        "SELECT item_id,sequence,sequence_index,ordinal,turn_item_id,turn_id,provider_turn_id,
                           COALESCE((SELECT provider_key FROM temp.fork_aliases alias WHERE alias.item_id=item.item_id),item_id) AS provider_key
                         FROM journal_items item INDEXED BY journal_items_visible_position
                         WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>?
                           AND (sequence,sequence_index,ordinal)>(?,?,?)
                         ORDER BY sequence,sequence_index,ordinal LIMIT ?",
                    )?;
                    let mut rows_q = stmt.query(params![
                        self.session_id,
                        self.epoch,
                        self.floor,
                        self.position.0,
                        self.position.1,
                        self.position.2,
                        rem
                    ])?;
                    let mut headers: Vec<Value> = Vec::new();
                    let mut exhausted = true;
                    while let Some(r) = rows_q.next()? {
                        let item_id: String = r.get(0)?;
                        let sequence: i64 = r.get(1)?;
                        let sequence_index: i64 = r.get(2)?;
                        let ordinal: i64 = r.get(3)?;
                        let turn_item_id: Option<String> = r.get(4)?;
                        let turn_id: Option<String> = r.get(5)?;
                        let provider_turn_id: Option<String> = r.get(6)?;
                        let provider_key: String = r.get(7)?;
                        self.after += 1;
                        headers.push(json!([
                            self.after,
                            item_id,
                            provider_key,
                            turn_item_id,
                            turn_id,
                            provider_turn_id,
                            sequence,
                            sequence_index,
                            ordinal
                        ]));
                        self.position = (sequence, sequence_index, ordinal);
                        let row_bytes = item_id.len()
                            + turn_item_id.as_deref().map_or(0, str::len)
                            + turn_id.as_deref().map_or(0, str::len)
                            + provider_turn_id.as_deref().map_or(0, str::len)
                            + 24;
                        units += 1;
                        bytes += row_bytes;
                        if !under_budget(units, bytes) {
                            exhausted = false;
                            break;
                        }
                    }
                    drop(rows_q);
                    if !headers.is_empty() {
                        let h_json =
                            serde_json::to_string(&headers).unwrap_or_else(|_| "[]".to_owned());
                        conn.prepare_cached(
                            "INSERT INTO temp.fork_headers(rank,item_id,provider_key,turn_item_id,turn_id,provider_turn_id,sequence,sequence_index,ordinal)
                             SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),
                               json_extract(value,'$[3]'),json_extract(value,'$[4]'),json_extract(value,'$[5]'),
                               json_extract(value,'$[6]'),json_extract(value,'$[7]'),json_extract(value,'$[8]') FROM json_each(?)",
                        )?
                        .execute([h_json])?;
                    }
                    if exhausted {
                        self.phase = PrepPhase::Members;
                        self.after = 0;
                    }
                }
                PrepPhase::Members => {
                    let rem = (MAX_ROWS - units) as i64;
                    let mut stmt = conn.prepare_cached(
                        "SELECT header.rank,header.item_id,header.provider_key,header.turn_item_id,header.turn_id,header.provider_turn_id,
                           root.provider_turn_id AS root_provider_turn_id,root.turn_id AS root_turn_id
                         FROM temp.fork_headers header LEFT JOIN temp.fork_headers root ON root.item_id=header.turn_item_id
                         WHERE header.rank>? ORDER BY header.rank LIMIT ?",
                    )?;
                    let mut rows_q = stmt.query(params![self.after, rem])?;
                    let mut members: Vec<Value> = Vec::new();
                    let mut exhausted = true;
                    while let Some(r) = rows_q.next()? {
                        let rank: i64 = r.get(0)?;
                        let item_id: String = r.get(1)?;
                        let provider_key: String = r.get(2)?;
                        let turn_item_id: Option<String> = r.get(3)?;
                        let turn_id: Option<String> = r.get(4)?;
                        let provider_turn_id: Option<String> = r.get(5)?;
                        let root_provider_turn_id: Option<String> = r.get(6)?;
                        let root_turn_id: Option<String> = r.get(7)?;
                        let member = header_member(
                            &item_id,
                            &provider_key,
                            turn_item_id.as_deref(),
                            turn_id.as_deref(),
                            provider_turn_id.as_deref(),
                            root_provider_turn_id.as_deref(),
                            root_turn_id.as_deref(),
                            self.source_thread_id.as_deref(),
                        );
                        members.push(json!([rank, member]));
                        self.after = rank;
                        let row_bytes = 8
                            + item_id.len()
                            + provider_key.len()
                            + turn_item_id.as_deref().map_or(0, str::len)
                            + turn_id.as_deref().map_or(0, str::len)
                            + provider_turn_id.as_deref().map_or(0, str::len);
                        units += 1;
                        bytes += row_bytes;
                        if !under_budget(units, bytes) {
                            exhausted = false;
                            break;
                        }
                    }
                    drop(rows_q);
                    if !members.is_empty() {
                        let m_json =
                            serde_json::to_string(&members).unwrap_or_else(|_| "[]".to_owned());
                        conn.prepare_cached(
                            "UPDATE temp.fork_headers AS header SET member=json_extract(wanted.value,'$[1]')
                             FROM json_each(?) wanted WHERE header.rank=json_extract(wanted.value,'$[0]')",
                        )?
                        .execute([m_json])?;
                    }
                    if exhausted {
                        if let Some(ref next_id) = self.next_item_id {
                            let next = conn
                                .prepare_cached(
                                    "SELECT rank,member FROM temp.fork_headers WHERE item_id=?",
                                )?
                                .query_row([next_id], |r| {
                                    Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?))
                                })
                                .optional()?
                                .ok_or_else(|| {
                                    ReadError::Message(
                                        "agent_session_fork:missing-boundary".to_owned(),
                                    )
                                })?;
                            self.end = match next.1 {
                                None => next.0,
                                Some(ref m) => conn.query_row(
                                    "SELECT rank FROM temp.fork_headers WHERE member=? ORDER BY rank LIMIT 1",
                                    [m],
                                    |r| r.get::<_, i64>(0),
                                )?,
                            };
                        }
                        self.phase = PrepPhase::Kept;
                        self.after = 0;
                    }
                }
                PrepPhase::Kept => {
                    let rem = (MAX_ROWS - units) as i64;
                    let mut stmt = conn.prepare_cached(
                        "SELECT rank,member FROM temp.fork_headers WHERE rank>? AND rank<? ORDER BY rank LIMIT ?",
                    )?;
                    let rows: Vec<(i64, Option<String>)> = stmt
                        .query_map(params![self.after, self.end, rem], |r| {
                            Ok((r.get(0)?, r.get(1)?))
                        })?
                        .collect::<rusqlite::Result<_>>()?;
                    let mut exhausted = true;
                    let mut ins_kept =
                        conn.prepare_cached("INSERT OR IGNORE INTO temp.fork_kept VALUES(?)")?;
                    for (rank, member) in rows {
                        let m_len = member.as_deref().map_or(0, str::len);
                        if let Some(m) = member {
                            ins_kept.execute([m])?;
                        }
                        self.after = rank;
                        units += 1;
                        bytes += 8 + m_len;
                        if !under_budget(units, bytes) {
                            exhausted = false;
                            break;
                        }
                    }
                    if exhausted {
                        self.phase = PrepPhase::Capture;
                        self.after = 0;
                    }
                }
                PrepPhase::Capture => {
                    if self.capture_state.is_none() {
                        self.capture_state = Some(ForkCapture {
                            session_id: self.session_id.clone(),
                            epoch: self.epoch.clone(),
                            source_thread_id: self.source_thread_id.clone(),
                            child_thread_id: self.child_thread_id.clone(),
                            end: self.end,
                            after: 0,
                            edges: Vec::new(),
                        });
                    }
                    let done = self
                        .capture_state
                        .as_mut()
                        .unwrap()
                        .next(conn, &start, &mut units, &mut bytes)?;
                    if done {
                        conn.execute_batch("COMMIT")?;
                        self.source_open = false;
                        self.capture_state = None;
                        self.presentation = Some(ForkPresentation {
                            source_thread_id: self.source_thread_id.clone(),
                            phase: PresPhase::Closure,
                            after: 0,
                            count: 0,
                            last_item_id: None,
                            pending_output: None,
                            closure_parent: None,
                        });
                        self.after = 0;
                        return Ok(json!({ "kind": "progress", "sourceReleased": true }));
                    }
                }
                PrepPhase::Closed => {
                    return Err(ReadError::Message("fork preparation is closed".to_owned()));
                }
            }
        }
        Ok(json!({ "kind": "progress", "sourceReleased": !self.source_open }))
    }
}

impl ForkCapture {
    fn next(
        &mut self,
        conn: &Connection,
        start: &Instant,
        units: &mut usize,
        bytes: &mut usize,
    ) -> Result<bool, ReadError> {
        let under_budget = |u: usize, b: usize| -> bool {
            u < MAX_ROWS
                && b < MAX_BYTES
                && (u == 0 || start.elapsed().as_millis() < TIME_BUDGET_MS)
        };
        let drain_edges = |edges: &mut Vec<(String, String)>,
                           u: &mut usize,
                           b: &mut usize|
         -> Result<(), ReadError> {
            if !edges.is_empty() {
                let mut stmt =
                    conn.prepare_cached("INSERT OR IGNORE INTO temp.fork_edges VALUES(?,?)")?;
                while under_budget(*u, *b) && !edges.is_empty() {
                    let (parent, child) = edges.remove(0);
                    stmt.execute(params![parent, child])?;
                    *u += 1;
                    *b += parent.len() + child.len();
                }
            }
            Ok(())
        };

        drain_edges(&mut self.edges, units, bytes)?;
        if !under_budget(*units, *bytes) {
            return Ok(false);
        }

        let rem = (MAX_ROWS - *units) as i64;
        let selection = "FROM temp.fork_headers header
          WHERE header.rank>? AND (header.rank<? OR EXISTS(SELECT 1 FROM temp.fork_kept WHERE member=header.member))
          ORDER BY header.rank LIMIT ?";
        let sql = format!(
            "SELECT header.rank,header.item_id,header.provider_key,
               item.wire_version,CASE WHEN item.wire_version={AGENT_SESSION_ITEM_WIRE_VERSION}
                 AND item.original_stop_note_json IS NOT NULL THEN item.wire_json END AS wire_json,
               item.payload_json, item.output_blob, item.item_owner_json
             FROM temp.fork_headers header LEFT JOIN journal_items item
               ON item.session_id=?3 AND item.epoch=?4 AND item.item_id=header.item_id
             WHERE header.rank>?1 AND (header.rank<?2 OR EXISTS(SELECT 1 FROM temp.fork_kept WHERE member=header.member))
             ORDER BY header.rank LIMIT ?5"
        );
        struct CandRow {
            rank: i64,
            item_id: String,
            provider_key: String,
            wire_version: Option<i64>,
            wire_json: Option<String>,
            payload_json: Option<String>,
            output_blob: Option<Vec<u8>>,
            item_owner_json: Option<String>,
        }
        let rows: Vec<CandRow> = conn
            .prepare_cached(&sql)?
            .query_map(
                params![self.after, self.end, self.session_id, self.epoch, rem],
                |r| {
                    Ok(CandRow {
                        rank: r.get(0)?,
                        item_id: r.get(1)?,
                        provider_key: r.get(2)?,
                        wire_version: r.get(3)?,
                        wire_json: r.get(4)?,
                        payload_json: r.get(5)?,
                        output_blob: r.get(6)?,
                        item_owner_json: r.get(7)?,
                    })
                },
            )?
            .collect::<rusqlite::Result<_>>()?;

        let mut states: Option<HashMap<String, String>> = None;
        let mut exhausted = true;
        let mut ins_body = conn.prepare_cached(
            "INSERT INTO temp.fork_bodies(rank,item_id,payload,mapped,body_bytes,lifecycle,turn_scope_id) VALUES(?,?,?,?,?,?,?)",
        )?;
        let mut ins_omit =
            conn.prepare_cached("INSERT OR IGNORE INTO temp.fork_omitted(id) VALUES(?)")?;

        for row in rows {
            let Some(ref raw_payload) = row.payload_json else {
                return Err(ReadError::Message(
                    "agent_session_fork:missing-source".to_owned(),
                ));
            };
            if row.wire_version != Some(AGENT_SESSION_ITEM_WIRE_VERSION)
                && row.wire_version != Some(JOURNAL_COMPRESSED_WIRE_VERSION)
                && states.is_none()
            {
                let ids: Vec<String> = conn
                    .prepare_cached(&format!("SELECT header.item_id {selection}"))?
                    .query_map(params![self.after, self.end, rem], |r| r.get(0))?
                    .collect::<rusqlite::Result<_>>()?;
                states = Some(read_journal_domain_stop_states(
                    conn,
                    &self.session_id,
                    &self.epoch,
                    &ids,
                )?);
            }

            let parsed = parse_json_str(raw_payload)?;
            let owned = hydrate_item_owner(parsed.clone(), row.item_owner_json.as_deref());
            let source = if !has_stored_output(&owned) {
                hydrate_text_tail(conn, &self.session_id, &self.epoch, owned)?
            } else {
                hydrate_item_output(owned, row.output_blob.as_deref())
            };
            let turn_state = states.as_ref().and_then(|s| {
                if source["turnScope"]["kind"].as_str() == Some("turn") {
                    source["turnScope"]["turnItemId"]
                        .as_str()
                        .and_then(|id| s.get(id).map(String::as_str))
                } else {
                    None
                }
            });
            let item = resolve_journal_domain_display(
                source,
                row.wire_version,
                row.wire_json.as_deref(),
                turn_state,
            );
            let payload = if item == parsed {
                raw_payload.clone()
            } else {
                serde_json::to_string(&item).map_err(|e| ReadError::Message(e.to_string()))?
            };

            let identity = parse_item_key(&row.provider_key);
            if identity.is_none() || item["itemId"].as_str() != Some(&row.item_id) {
                return Err(ReadError::Message(
                    "agent_session_fork:missing-identity".to_owned(),
                ));
            }
            let identity = identity.unwrap();
            let mapped = match identity {
                crate::journal_item::ParsedItemKey::Codex {
                    thread_id,
                    turn_id,
                    ordinal,
                } if Some(thread_id.as_str()) == self.source_thread_id.as_deref()
                    && self.child_thread_id.is_some() =>
                {
                    let c_tid = self.child_thread_id.as_deref().unwrap();
                    format!(
                        "codex:{}:{}:{ordinal}",
                        provider_key_part(c_tid),
                        provider_key_part(&turn_id)
                    )
                }
                _ => row.provider_key.clone(),
            };
            let mut shell = item.clone();
            shell["body"] = Value::Null;
            let shell_bytes = serde_json::to_vec(&shell).map_or(0, |v| v.len());
            let body_bytes = payload.len().saturating_sub(shell_bytes) + 4;
            let lifecycle = i64::from(read_turn(&item["body"]).is_some());
            let turn_scope = if item["turnScope"]["kind"].as_str() == Some("turn") {
                item["turnScope"]["turnItemId"].as_str().map(str::to_owned)
            } else {
                None
            };
            ins_body.execute(params![
                row.rank,
                item["itemId"].as_str().unwrap_or(""),
                payload,
                mapped,
                body_bytes as i64,
                lifecycle,
                turn_scope
            ])?;
            self.edges = fork_dependencies(&item);
            if omit_fork_presentation(&item["body"]) {
                if let Some(id) = item["itemId"].as_str() {
                    ins_omit.execute([id])?;
                }
            }
            self.after = row.rank;
            *units += 1;
            *bytes += 8
                + row.item_id.len()
                + row.provider_key.len()
                + row.wire_version.map_or(0, |_| 8)
                + row.wire_json.as_deref().map_or(0, str::len)
                + payload.len()
                + row.item_owner_json.as_deref().map_or(0, str::len);
            drain_edges(&mut self.edges, units, bytes)?;
            if !under_budget(*units, *bytes) {
                exhausted = false;
                break;
            }
        }
        Ok(exhausted)
    }
}

impl ForkPresentation {
    fn next(&mut self, conn: &Connection) -> Result<Value, ReadError> {
        let start = Instant::now();
        let mut units = 0usize;
        let mut bytes = 0usize;
        let under_budget = |u: usize, b: usize| -> bool {
            u < MAX_ROWS
                && b < MAX_BYTES
                && (u == 0 || start.elapsed().as_millis() < TIME_BUDGET_MS)
        };

        while under_budget(units, bytes) {
            match self.phase {
                PresPhase::Closure => {
                    if self.closure_parent.is_none() {
                        let row = conn
                            .prepare_cached(
                                "SELECT rowid,id FROM temp.fork_omitted WHERE processed=0 ORDER BY rowid LIMIT 1",
                            )?
                            .query_row([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
                            .optional()?;
                        let Some((rowid, id)) = row else {
                            self.phase = PresPhase::Notices;
                            self.after = 0;
                            continue;
                        };
                        self.closure_parent = Some(ClosureParent {
                            rowid,
                            id,
                            after: None,
                        });
                    }
                    let parent = self.closure_parent.as_mut().unwrap();
                    let edge: Option<String> = match parent.after {
                        None => conn
                            .prepare_cached(
                                "SELECT child FROM temp.fork_edges WHERE parent=? ORDER BY child LIMIT 1",
                            )?
                            .query_row([&parent.id], |r| r.get(0))
                            .optional()?,
                        Some(ref after) => conn
                            .prepare_cached(
                                "SELECT child FROM temp.fork_edges WHERE parent=? AND child>? ORDER BY child LIMIT 1",
                            )?
                            .query_row(params![&parent.id, after], |r| r.get(0))
                            .optional()?,
                    };
                    if let Some(child) = edge {
                        conn.prepare_cached(
                            "INSERT OR IGNORE INTO temp.fork_omitted(id) VALUES(?)",
                        )?
                        .execute([&child])?;
                        bytes += child.len();
                        units += 1;
                        parent.after = Some(child);
                    } else {
                        conn.prepare_cached(
                            "UPDATE temp.fork_omitted SET processed=1 WHERE rowid=?",
                        )?
                        .execute([parent.rowid])?;
                        bytes += parent.id.len();
                        units += 1;
                        self.closure_parent = None;
                    }
                }
                PresPhase::Notices => {
                    let rem = (MAX_ROWS - units) as i64;
                    let mut stmt = conn.prepare_cached(
                        "SELECT body.rank,body.item_id,body.lifecycle,body.turn_scope_id,
                           header.provider_key,header.member,root.provider_key AS root_provider_key,root.turn_id AS root_turn_id
                         FROM temp.fork_bodies body JOIN temp.fork_headers header ON header.rank=body.rank
                         LEFT JOIN temp.fork_headers root ON root.item_id=body.turn_scope_id
                         WHERE body.rank>? AND NOT EXISTS(SELECT 1 FROM temp.fork_omitted WHERE id=body.item_id)
                         ORDER BY body.rank LIMIT ?",
                    )?;
                    let mut rows_q = stmt.query(params![self.after, rem])?;
                    let mut anchors: HashMap<String, i64> = HashMap::new();
                    let mut exhausted = true;
                    while let Some(r) = rows_q.next()? {
                        let rank: i64 = r.get(0)?;
                        let item_id: String = r.get(1)?;
                        let lifecycle: i64 = r.get(2)?;
                        let turn_scope_id: Option<String> = r.get(3)?;
                        let provider_key: String = r.get(4)?;
                        let member: Option<String> = r.get(5)?;
                        let root_provider_key: Option<String> = r.get(6)?;
                        let root_turn_id: Option<String> = r.get(7)?;
                        let mut matched_notice = false;
                        if let Some(crate::journal_item::ParsedItemKey::Legacy {
                            agent,
                            session_id,
                            record_id,
                        }) = parse_item_key(&provider_key)
                        {
                            if let Some(anchor) = record_id.strip_prefix("continued-outside:") {
                                matched_notice = true;
                                let notice = if agent == "codex" {
                                    serde_json::to_string(&["codex", anchor]).unwrap()
                                } else if agent == "claude" {
                                    serde_json::to_string(&["row", anchor]).unwrap()
                                } else {
                                    serde_json::to_string(&[
                                        agent.as_str(),
                                        session_id.as_str(),
                                        provider_key_part(anchor).as_str(),
                                    ])
                                    .unwrap()
                                };
                                conn.prepare_cached(
                                    "UPDATE temp.fork_bodies SET notice=? WHERE rank=?",
                                )?
                                .execute(params![notice, rank])?;
                                bytes += notice.len();
                            }
                        }
                        if !matched_notice && lifecycle == 0 {
                            let mut add_anchor = |anchor: String| {
                                bytes += anchor.len();
                                anchors.insert(anchor, rank);
                            };
                            add_anchor(serde_json::to_string(&["row", &item_id]).unwrap());
                            add_anchor(serde_json::to_string(&["row", &provider_key]).unwrap());
                            if self.source_thread_id.is_some() {
                                if let Some(ref m) = member {
                                    add_anchor(serde_json::to_string(&["codex", m]).unwrap());
                                }
                            } else if turn_scope_id.is_some() {
                                let root_id = root_provider_key.as_deref().and_then(parse_item_key);
                                let key_part = root_turn_id
                                    .as_deref()
                                    .and_then(provider_timeline_turn_key_part);
                                if let (
                                    Some(crate::journal_item::ParsedItemKey::Legacy {
                                        agent,
                                        session_id,
                                        ..
                                    }),
                                    Some(kp),
                                ) = (root_id, key_part)
                                {
                                    add_anchor(
                                        serde_json::to_string(&[
                                            agent.as_str(),
                                            session_id.as_str(),
                                            kp,
                                        ])
                                        .unwrap(),
                                    );
                                }
                            }
                        }
                        self.after = rank;
                        units += 1;
                        bytes += 16
                            + item_id.len()
                            + turn_scope_id.as_deref().map_or(0, str::len)
                            + provider_key.len()
                            + member.as_deref().map_or(0, str::len)
                            + root_provider_key.as_deref().map_or(0, str::len)
                            + root_turn_id.as_deref().map_or(0, str::len);
                        if !under_budget(units, bytes) {
                            exhausted = false;
                            break;
                        }
                    }
                    drop(rows_q);
                    if !anchors.is_empty() {
                        let pairs: Vec<Value> =
                            anchors.into_iter().map(|(a, r)| json!([a, r])).collect();
                        let a_json =
                            serde_json::to_string(&pairs).unwrap_or_else(|_| "[]".to_owned());
                        conn.prepare_cached(
                            "INSERT INTO temp.fork_work(anchor,last_rank)
                             SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?) WHERE 1
                             ON CONFLICT(anchor) DO UPDATE SET last_rank=MAX(fork_work.last_rank,excluded.last_rank)",
                        )?
                        .execute([a_json])?;
                    }
                    if exhausted {
                        self.phase = PresPhase::Output;
                        self.after = 0;
                    }
                }
                PresPhase::Output => {
                    let mut page: Vec<Value> = Vec::new();
                    let ordinal = self.count;
                    if let Some(pending) = self.pending_output.take() {
                        self.after = pending.rank;
                        self.count += 1;
                        self.last_item_id = Some(pending.mapped);
                        units += 1;
                        bytes += pending.bytes;
                        page.push(pending.item);
                    }
                    if under_budget(units, bytes) {
                        let (sources, mappings) =
                            self.output_window(conn, MAX_ROWS - units, &start)?;
                        if sources.is_empty() {
                            self.phase = PresPhase::Done;
                        }
                        for src in sources {
                            let mut rewritten = false;
                            let body = map_body_links(&src.item["body"], |id| {
                                let mapped = mappings.get(id).map(String::as_str).unwrap_or(id);
                                if mapped != id {
                                    rewritten = true;
                                }
                                mapped.to_owned()
                            });
                            let body_unchanged = !rewritten;
                            let identity = item_identity_json(&src.mapped)?;
                            let mut out_obj = Map::new();
                            out_obj.insert("identity".to_owned(), identity);
                            out_obj.insert("body".to_owned(), body);
                            out_obj.insert("observedAt".to_owned(), src.item["observedAt"].clone());
                            out_obj.insert("ownerFence".to_owned(), json!(0));
                            for key in [
                                "agentId",
                                "parentAgentId",
                                "providerParentRef",
                                "producerKind",
                                "attempt",
                            ] {
                                if let Some(v) = src.item.get(key).filter(|v| !v.is_null()) {
                                    out_obj.insert(key.to_owned(), v.clone());
                                }
                            }
                            if let Some(ts) = src.item.get("turnScope").filter(|v| v.is_object()) {
                                if ts["kind"].as_str() == Some("turn") {
                                    let tid = ts["turnItemId"].as_str().unwrap_or("");
                                    let mapped_tid =
                                        mappings.get(tid).map(String::as_str).unwrap_or(tid);
                                    out_obj.insert(
                                        "turnScope".to_owned(),
                                        json!({ "kind": "turn", "turnItemId": mapped_tid }),
                                    );
                                } else {
                                    out_obj.insert("turnScope".to_owned(), ts.clone());
                                }
                            }
                            let output = Value::Object(out_obj);
                            let out_bytes = if body_unchanged {
                                let mut shell = output.clone();
                                shell["body"] = Value::Null;
                                src.body_bytes + serde_json::to_vec(&shell).map_or(0, |v| v.len())
                                    - 4
                            } else {
                                serde_json::to_vec(&output).map_or(0, |v| v.len())
                            };
                            let formed = ForkOutput {
                                rank: src.rank,
                                mapped: src.mapped,
                                item: output,
                                bytes: out_bytes,
                            };
                            if !page.is_empty() && bytes + formed.bytes > MAX_BYTES {
                                self.pending_output = Some(formed);
                                break;
                            }
                            self.after = formed.rank;
                            self.count += 1;
                            self.last_item_id = Some(formed.mapped);
                            units += 1;
                            bytes += formed.bytes;
                            page.push(formed.item);
                            if !under_budget(units, bytes) {
                                break;
                            }
                        }
                    }
                    if !page.is_empty() {
                        return Ok(json!({
                            "kind": "page",
                            "ordinal": ordinal,
                            "items": page,
                            "bytes": bytes,
                        }));
                    }
                }
                PresPhase::Done => {
                    return Ok(json!({
                        "kind": "complete",
                        "count": self.count,
                        "lastItemId": self.last_item_id,
                    }));
                }
            }
        }
        Ok(json!({ "kind": "progress", "sourceReleased": true }))
    }

    fn output_window(
        &self,
        conn: &Connection,
        limit: usize,
        start: &Instant,
    ) -> Result<(Vec<OutputSource>, HashMap<String, String>), ReadError> {
        let mut stmt = conn.prepare_cached(
            "SELECT body.rank,body.item_id,body.payload,body.mapped,body.body_bytes FROM temp.fork_bodies body
             WHERE rank>? AND NOT EXISTS(SELECT 1 FROM temp.fork_omitted WHERE id=body.item_id)
               AND (notice IS NULL OR EXISTS(SELECT 1 FROM temp.fork_work WHERE anchor=body.notice AND last_rank>body.rank))
             ORDER BY rank LIMIT ?",
        )?;
        let mut rows_q = stmt.query(params![self.after, limit as i64])?;
        let mut sources = Vec::new();
        let mut links = HashSet::new();
        let mut bytes = 0usize;
        while let Some(r) = rows_q.next()? {
            let rank: i64 = r.get(0)?;
            let item_id: String = r.get(1)?;
            let payload: String = r.get(2)?;
            let mapped: String = r.get(3)?;
            let body_bytes: i64 = r.get(4)?;
            let size = 16 + item_id.len() + payload.len() + mapped.len();
            if !sources.is_empty() && bytes + size > MAX_BYTES {
                break;
            }
            let item = parse_json_str(&payload)?;
            for (parent, child) in fork_dependencies(&item) {
                if child == item_id {
                    links.insert(parent);
                }
            }
            sources.push(OutputSource {
                rank,
                mapped,
                body_bytes: body_bytes.max(0) as usize,
                item,
            });
            bytes += size;
            if bytes >= MAX_BYTES || start.elapsed().as_millis() >= TIME_BUDGET_MS {
                break;
            }
        }
        drop(rows_q);
        let mut mappings = HashMap::new();
        if !links.is_empty() {
            let links_vec: Vec<String> = links.into_iter().collect();
            let l_json = serde_json::to_string(&links_vec).unwrap_or_else(|_| "[]".to_owned());
            let mut m_stmt = conn.prepare_cached(
                "SELECT body.item_id,body.mapped FROM json_each(?) wanted
                 CROSS JOIN temp.fork_bodies body WHERE body.item_id=wanted.value",
            )?;
            let mut m_rows = m_stmt.query([l_json])?;
            while let Some(r) = m_rows.next()? {
                mappings.insert(r.get(0)?, r.get(1)?);
            }
        }
        Ok((sources, mappings))
    }
}

struct OutputSource {
    rank: i64,
    mapped: String,
    body_bytes: usize,
    item: Value,
}

fn create_fork_workspace(conn: &Connection) -> Result<(), ReadError> {
    let mut stmt = conn.prepare_cached("PRAGMA compile_options")?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        if let ValueRef::Text(b) = r.get_ref(0)? {
            if b == b"TEMP_STORE=3" {
                return Err(ReadError::Message(
                    "fork preparation requires file-backed temporary storage".to_owned(),
                ));
            }
        }
    }
    drop(rows);
    conn.execute_batch("PRAGMA temp_store=FILE; PRAGMA temp.cache_size=-2048;")?;
    let temp_store: i64 = conn.pragma_query_value(None, "temp_store", |r| r.get(0))?;
    if temp_store != 1 {
        return Err(ReadError::Message(
            "fork preparation temporary storage is not file-backed".to_owned(),
        ));
    }
    conn.execute_batch(
        "CREATE TEMP TABLE fork_headers(rank INTEGER PRIMARY KEY,item_id TEXT UNIQUE,provider_key TEXT,
           member TEXT,turn_item_id TEXT,turn_id TEXT,provider_turn_id TEXT,sequence INTEGER,sequence_index INTEGER,ordinal INTEGER,candidate INTEGER NOT NULL DEFAULT 0);
         CREATE INDEX temp.fork_headers_member ON fork_headers(member,rank);
         CREATE TEMP TABLE fork_aliases(item_id TEXT PRIMARY KEY,provider_key TEXT NOT NULL);
         CREATE TEMP TABLE fork_kept(member TEXT PRIMARY KEY);
         CREATE TEMP TABLE fork_bodies(rank INTEGER PRIMARY KEY,item_id TEXT UNIQUE,mapped TEXT NOT NULL,notice TEXT,
           body_bytes INTEGER NOT NULL,lifecycle INTEGER NOT NULL,turn_scope_id TEXT,payload TEXT NOT NULL);
         CREATE TEMP TABLE fork_edges(parent TEXT NOT NULL,child TEXT NOT NULL,PRIMARY KEY(parent,child)) WITHOUT ROWID;
         CREATE TEMP TABLE fork_omitted(id TEXT UNIQUE,processed INTEGER NOT NULL DEFAULT 0);
         CREATE INDEX temp.fork_omitted_pending ON fork_omitted(processed);
         CREATE TEMP TABLE fork_work(anchor TEXT PRIMARY KEY,last_rank INTEGER NOT NULL);",
    )?;
    Ok(())
}

fn saved_conversation_missing() -> ReadError {
    ReadError::Refusal {
        name: "AgentSessionRefusalError",
        code: "agent_session_operation_invalid",
        details: json!({ "reason": "savedConversationMissing" }),
        message: "The source context changed while copying this chat. Try again.",
    }
}

fn validate_fork_source(
    conn: &Connection,
    proof: &Value,
) -> Result<(String, Option<String>), ReadError> {
    let session_id = req_str(proof, "sessionId")?;
    let through_item_id = req_str(proof, "throughItemId")?;
    let capability = req_str(proof, "capability")?;
    let retained_proof = req_str(proof, "retained")?;
    let location_proof = &proof["location"];
    let submissions_token_proof = proof.get("submissionsToken").and_then(Value::as_str);

    let saved = conn
        .query_row(
            "SELECT record_json FROM agent_session_records WHERE session_id=?",
            [session_id],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    let Some(raw_record) = saved else {
        return Err(saved_conversation_missing());
    };
    let Ok(record_val) = parse_json_str(&raw_record) else {
        return Err(saved_conversation_missing());
    };
    let Some(decoded_chain) = validate_and_decode_record(&record_val, session_id) else {
        return Err(saved_conversation_missing());
    };
    let head = decoded_chain.last();
    let pending_clear = record_val
        .get("providerContextBoundary")
        .is_some_and(Value::is_object)
        && head.is_none();
    let rewind_phase = record_val["rewind"]["phase"].as_str();
    let cmd = &record_val["conversationCommand"];
    let cmd_blocking = cmd["command"].as_str() == Some("clear")
        && matches!(
            (cmd["phase"].as_str(), cmd["state"].as_str()),
            (Some("prepared"), _) | (_, Some("unknown"))
        );
    if (capability != "portable" && (head.is_none() || pending_clear))
        || matches!(rewind_phase, Some("prepared" | "provider-succeeded"))
        || cmd_blocking
        || !locations_equal(&record_val["location"], location_proof)
    {
        return Err(saved_conversation_missing());
    }

    let epoch = conn
        .query_row(
            "SELECT epoch FROM journal_chat_state WHERE session_id=? AND epoch IS NOT NULL",
            [session_id],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    let Some(epoch) = epoch else {
        return Err(saved_conversation_missing());
    };

    let read = read_fork_boundary(
        conn,
        session_id,
        &epoch,
        &json!({ "itemId": through_item_id, "compareSubmissions": capability == "tip" }),
    )?;
    let snapshot = &read["boundary"]["snapshot"];
    let submissions_token = read["boundary"]["submissionsToken"].as_str();
    let items = snapshot["items"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let submissions = snapshot["submissions"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);

    let index = items
        .iter()
        .position(|it| it["itemId"].as_str() == Some(through_item_id));
    let Some(idx) = index else {
        return Err(saved_conversation_missing());
    };
    let selected = &items[idx];
    if !is_root_item(selected)
        || selected["body"]["kind"].as_str() != Some("message")
        || selected["body"]["role"].as_str() != Some("assistant")
    {
        return Err(saved_conversation_missing());
    }
    let turn_id = if selected["turnScope"]["kind"].as_str() == Some("turn") {
        selected["turnScope"]["turnItemId"].as_str()
    } else {
        None
    };
    let root = turn_id.and_then(|tid| items.iter().find(|it| it["itemId"].as_str() == Some(tid)));
    let next = items[idx + 1..].iter().find(|it| {
        if !is_root_item(it) {
            return false;
        }
        if read_turn(&it["body"]).is_some() {
            it["itemId"].as_str() != turn_id
        } else {
            it["body"]["kind"].as_str() == Some("message")
                && it["body"]["role"].as_str() == Some("user")
                && it["turnScope"]["kind"].as_str() != Some("turn")
                && !it["body"]["blocks"].as_array().is_some_and(|b| {
                    b.iter()
                        .any(|blk| blk["type"].as_str() == Some("tool-result"))
                })
        }
    });
    let next_item_id = next.and_then(|n| n["itemId"].as_str()).map(str::to_owned);
    let latest = next.is_none();

    let mut provider_keys: HashMap<String, String> = HashMap::new();
    for s in submissions {
        if let Some(cid) = s["clientMessageId"].as_str() {
            let k = submission_key(cid);
            let (pk, _) = rewind_key_for_submission(s, &k);
            provider_keys.insert(k, pk);
        }
    }
    let native_identity = |item_id: &str| -> Value {
        let key = provider_keys
            .get(item_id)
            .map(String::as_str)
            .unwrap_or(item_id);
        match parse_item_key(key) {
            Some(crate::journal_item::ParsedItemKey::Claude { session_id, uuid }) => json!({
                "provider": "claude",
                "sessionId": session_id,
                "uuid": uuid,
            }),
            Some(crate::journal_item::ParsedItemKey::Codex {
                thread_id,
                turn_id,
                ordinal,
            }) => json!({
                "provider": "codex",
                "threadId": thread_id,
                "turnId": turn_id,
                "ordinal": ordinal,
            }),
            _ => Value::Null,
        }
    };

    let identity = native_identity(selected["itemId"].as_str().unwrap_or(""));
    let opener_id = root
        .and_then(|r| read_turn(&r["body"]))
        .and_then(|t| t["userItemId"].as_str().map(str::to_owned));
    let opener = opener_id
        .as_deref()
        .map(&native_identity)
        .unwrap_or(Value::Null);

    let mut expected_retained = Map::new();
    expected_retained.insert("selected".to_owned(), selected["itemId"].clone());
    if let Some(r) = root {
        expected_retained.insert("root".to_owned(), r["itemId"].clone());
    }
    expected_retained.insert("identity".to_owned(), identity);
    if !opener.is_null() {
        expected_retained.insert("opener".to_owned(), opener);
    }
    if let Some(floor_v) = record_val
        .get("providerContextBoundary")
        .filter(|v| !v.is_null())
    {
        expected_retained.insert("floor".to_owned(), floor_v.clone());
    }
    if let Some(rewind_v) = record_val.get("rewind").filter(|v| !v.is_null()) {
        expected_retained.insert("rewind".to_owned(), rewind_v.clone());
    }
    if capability != "portable" {
        if let Some(h) = head {
            if capability == "tip" {
                expected_retained.insert("head".to_owned(), h.clone());
            } else {
                expected_retained
                    .insert("head".to_owned(), json!(provider_handle_root(&h["handle"])));
            }
        }
    }

    let Ok(proof_retained_val) = parse_json_str(retained_proof) else {
        return Err(saved_conversation_missing());
    };
    if Value::Object(expected_retained) != proof_retained_val
        || (capability == "tip" && (!latest || submissions_token != submissions_token_proof))
    {
        return Err(saved_conversation_missing());
    }

    Ok((epoch, next_item_id))
}

fn validate_and_decode_record(val: &Value, session_id: &str) -> Option<Vec<Value>> {
    if val["schemaVersion"].as_i64() != Some(2) || val["sessionId"].as_str() != Some(session_id) {
        return None;
    }
    let loc = &val["location"];
    if !loc.is_object()
        || !is_bounded_str(loc["executionHostId"].as_str(), 512)
        || !(loc["wslDistro"].is_null() || is_bounded_str(loc["wslDistro"].as_str(), 512))
        || !is_bounded_str(loc["workspaceId"].as_str(), 512)
        || !matches!(
            loc["workspaceKind"].as_str(),
            Some("git-worktree" | "folder")
        )
    {
        return None;
    }
    if !is_namespace_part(val["provider"].as_str()) {
        return None;
    }
    if !val["accountHome"].is_object() {
        return None;
    }
    if val.as_object()?.contains_key("launchEnv") {
        return None;
    }
    let lease = &val["lease"];
    if !lease.is_object() || lease["sessionId"].as_str() != Some(session_id) {
        return None;
    }
    if !matches!(
        lease["claimStatus"].as_str(),
        Some("reserved" | "live" | "conflicted" | "released")
    ) {
        return None;
    }
    if lease["claimStatus"].as_str() == Some("live") && !lease["ownerProcess"].is_object() {
        return None;
    }
    let raw_chain = val["providerHandleChain"].as_array()?;
    let mut decoded = Vec::with_capacity(raw_chain.len());
    for link in raw_chain {
        let mut obj = link.as_object()?.clone();
        let h = decode_persisted_handle(obj.get("handle")?)?;
        obj.insert("handle".to_owned(), h);
        decoded.push(Value::Object(obj));
    }
    if let Some(head) = decoded.last() {
        if head["handle"]["agent"].as_str() != val["provider"].as_str() {
            return None;
        }
        if lease["claimStatus"].as_str() == Some("live") {
            if let Some(proven) = lease["provenHandleLinkId"].as_str() {
                if head["linkId"].as_str() != Some(proven)
                    || head["mintedAtFence"].as_i64() != lease["runtimeFence"].as_i64()
                {
                    return None;
                }
            }
        }
    }
    Some(decoded)
}

fn decode_persisted_handle(val: &Value) -> Option<Value> {
    let obj = val.as_object()?;
    if obj.contains_key("provider")
        && ["transport", "agent", "nativeId", "resumeCursor"]
            .iter()
            .any(|k| obj.contains_key(*k))
    {
        return None;
    }
    match obj.get("provider").and_then(Value::as_str) {
        Some("claude") => {
            let sid = obj.get("sessionId").and_then(Value::as_str)?;
            if !is_handle_field(sid) {
                return None;
            }
            let leaf = obj.get("leafUuid")?;
            let mut res = json!({
                "transport": "claude-sdk",
                "agent": "claude",
                "nativeId": sid,
            });
            if let Some(l) = leaf.as_str() {
                if !is_handle_field(l) {
                    return None;
                }
                res["resumeCursor"] = json!(l);
            } else if !leaf.is_null() {
                return None;
            }
            Some(res)
        }
        Some("codex") => {
            let tid = obj.get("threadId").and_then(Value::as_str)?;
            if !is_handle_field(tid) {
                return None;
            }
            Some(json!({
                "transport": "codex-app-server",
                "agent": "codex",
                "nativeId": tid,
            }))
        }
        Some(_) => None,
        None => {
            let t = obj.get("transport").and_then(Value::as_str)?;
            let a = obj.get("agent").and_then(Value::as_str)?;
            let n = obj.get("nativeId").and_then(Value::as_str)?;
            if !is_namespace_part(Some(t))
                || !is_namespace_part(Some(a))
                || !is_handle_field(n)
                || (t == "claude-sdk" && a == "claude")
                || (t == "codex-app-server" && a == "codex")
            {
                return None;
            }
            Some(val.clone())
        }
    }
}

fn provider_handle_root(handle: &Value) -> String {
    let transport = handle["transport"].as_str().unwrap_or("");
    let agent = handle["agent"].as_str().unwrap_or("");
    let native_id = handle["nativeId"].as_str().unwrap_or("");
    let quoted = serde_json::to_string(native_id).unwrap_or_else(|_| "\"\"".to_owned());
    if transport == "claude-sdk" && agent == "claude" {
        format!("claude:{quoted}")
    } else if transport == "codex-app-server" && agent == "codex" {
        format!("codex:{quoted}")
    } else {
        format!("{transport}/{agent}:{quoted}")
    }
}

fn locations_equal(a: &Value, b: &Value) -> bool {
    a["executionHostId"].as_str() == b["executionHostId"].as_str()
        && a["wslDistro"].as_str() == b["wslDistro"].as_str()
        && a["workspaceId"].as_str() == b["workspaceId"].as_str()
        && a["workspaceKind"].as_str() == b["workspaceKind"].as_str()
}

fn is_bounded_str(val: Option<&str>, max: usize) -> bool {
    val.is_some_and(|s| !s.is_empty() && s.len() <= max)
}

fn is_handle_field(val: &str) -> bool {
    !val.is_empty() && val.len() <= 512 && val == val.trim()
}

fn is_namespace_part(val: Option<&str>) -> bool {
    let Some(s) = val else { return false };
    if s.is_empty() || s.len() > 64 {
        return false;
    }
    let mut chars = s.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    first.is_ascii_alphabetic() && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn rewind_key_for_submission(submission: &Value, key: &str) -> (String, bool) {
    let rejected = submission["dispatchState"].as_str() == Some("rejected");
    let omitted = is_queued_submission(submission) || rejected;
    if omitted {
        (key.to_owned(), true)
    } else if submission["dispatchState"].as_str() == Some("accepted") {
        let pk = submission["providerItemId"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or(key)
            .to_owned();
        (pk, false)
    } else {
        (key.to_owned(), false)
    }
}

#[allow(clippy::too_many_arguments)]
fn header_member(
    item_id: &str,
    provider_key: &str,
    turn_item_id: Option<&str>,
    turn_id: Option<&str>,
    provider_turn_id: Option<&str>,
    root_provider_turn_id: Option<&str>,
    root_turn_id: Option<&str>,
    source_thread_id: Option<&str>,
) -> Option<String> {
    if let Some(tid) = source_thread_id {
        let identity = parse_item_key(provider_key);
        let lifecycle_turn = if turn_item_id.is_none() {
            provider_turn_id.or(turn_id)
        } else {
            root_provider_turn_id.or(root_turn_id)
        };
        if let Some(crate::journal_item::ParsedItemKey::Codex {
            thread_id,
            turn_id: codex_turn_id,
            ..
        }) = identity
        {
            if thread_id == tid {
                return Some(codex_turn_id);
            }
        }
        lifecycle_turn.map(str::to_owned)
    } else if let Some(tid) = turn_item_id {
        Some(tid.to_owned())
    } else if turn_id.is_some() {
        Some(item_id.to_owned())
    } else {
        None
    }
}

fn provider_timeline_turn_key_part(turn_id: &str) -> Option<&str> {
    let mut parts = turn_id.split(':');
    let first = parts.next()?;
    let _ns = parts.next()?;
    let third = parts.next()?;
    if parts.next().is_none() && first == "p" {
        Some(third)
    } else {
        None
    }
}

fn item_identity_json(key: &str) -> Result<Value, ReadError> {
    match parse_item_key(key) {
        Some(crate::journal_item::ParsedItemKey::Orca { client_message_id }) => Ok(json!({
            "provider": "orca",
            "clientMessageId": client_message_id,
        })),
        Some(crate::journal_item::ParsedItemKey::Claude { session_id, uuid }) => Ok(json!({
            "provider": "claude",
            "sessionId": session_id,
            "uuid": uuid,
        })),
        Some(crate::journal_item::ParsedItemKey::Codex {
            thread_id,
            turn_id,
            ordinal,
        }) => Ok(json!({
            "provider": "codex",
            "threadId": thread_id,
            "turnId": turn_id,
            "ordinal": ordinal,
        })),
        Some(crate::journal_item::ParsedItemKey::Legacy {
            agent,
            session_id,
            record_id,
        }) => Ok(json!({
            "provider": "legacy",
            "agent": agent,
            "sessionId": session_id,
            "recordId": record_id,
        })),
        None => Err(ReadError::Message(format!(
            "Invalid agent journal item key: {key}"
        ))),
    }
}

fn fork_dependencies(item: &Value) -> Vec<(String, String)> {
    let mut edges = Vec::new();
    let item_id = item["itemId"].as_str().unwrap_or("").to_owned();
    let body = &item["body"];
    if body["kind"].as_str() == Some("turn") {
        if let Some(uid) = body["userItemId"].as_str() {
            edges.push((uid.to_owned(), item_id.clone()));
        }
    }
    if body["kind"].as_str() == Some("status") {
        if let Some(uid) = body["turnLifecycle"]["userItemId"].as_str() {
            edges.push((uid.to_owned(), item_id.clone()));
        }
    }
    if item["turnScope"]["kind"].as_str() == Some("turn") {
        if let Some(tid) = item["turnScope"]["turnItemId"].as_str() {
            edges.push((tid.to_owned(), item_id.clone()));
        }
    }
    if let Some(aid) = item["agentId"].as_str() {
        edges.push((format!("agent:{aid}"), item_id.clone()));
        if let Some(paid) = item["parentAgentId"].as_str() {
            edges.push((format!("agent:{paid}"), format!("agent:{aid}")));
        }
    }
    if let Some(pref) = item["providerParentRef"].as_str() {
        edges.push((format!("tool:{pref}"), item_id.clone()));
        if let Some(aid) = item["agentId"].as_str() {
            edges.push((format!("tool:{pref}"), format!("agent:{aid}")));
        }
    }
    if body["kind"].as_str() == Some("tool-call") {
        if let Some(cid) = body["callId"].as_str() {
            edges.push((item_id.clone(), format!("tool:{cid}")));
        }
    }
    if body["kind"].as_str() == Some("message") {
        if let Some(blocks) = body["blocks"].as_array() {
            for block in blocks {
                let bt = block["type"].as_str();
                if bt == Some("tool-result") {
                    if let Some(fid) = block["fullOutputItemId"].as_str() {
                        edges.push((fid.to_owned(), item_id.clone()));
                    }
                } else if bt == Some("text") {
                    if let Some(uid) = block["usageLimitTurnItemId"].as_str() {
                        edges.push((uid.to_owned(), item_id.clone()));
                    }
                    if let Some(oid) = block["orcaStop"]["turnItemId"].as_str() {
                        edges.push((oid.to_owned(), item_id.clone()));
                    }
                } else if bt == Some("tool-call") {
                    if let Some(cid) = block["callId"].as_str() {
                        edges.push((item_id.clone(), format!("tool:{cid}")));
                    }
                } else if bt == Some("subagent") {
                    if let Some(hid) = block["id"].as_str() {
                        edges.push((item_id.clone(), format!("agent:{hid}")));
                    }
                } else if bt == Some("subagent-group") {
                    if let Some(agents) = block["agents"].as_array() {
                        for a in agents {
                            if let Some(hid) = a["id"].as_str() {
                                edges.push((item_id.clone(), format!("agent:{hid}")));
                            }
                        }
                    }
                }
            }
        }
    }
    edges
}

fn omit_fork_presentation(body: &Value) -> bool {
    let kind = body["kind"].as_str();
    let has_unsettled_helper = kind == Some("message")
        && body["blocks"].as_array().is_some_and(|blocks| {
            blocks.iter().any(|block| match block["type"].as_str() {
                Some("subagent") => block["state"].as_str() == Some("working"),
                Some("subagent-group") => block["agents"].as_array().is_some_and(|agents| {
                    agents
                        .iter()
                        .any(|a| a["state"].as_str() == Some("working"))
                }),
                _ => false,
            })
        });
    let turn_running = read_turn(body).is_some_and(|t| t["state"].as_str() == Some("running"));
    let tool_running = kind == Some("tool-call") && body["state"].as_str() == Some("running");
    let msg_running = kind == Some("message")
        && (body["state"].as_str() == Some("running")
            || body["blocks"].as_array().is_some_and(|blocks| {
                blocks.iter().any(|b| match b["type"].as_str() {
                    Some("background-task") => matches!(
                        b["state"].as_str(),
                        Some("working" | "monitoring" | "waiting")
                    ),
                    Some("tool-call") => b["state"].as_str() == Some("running"),
                    _ => false,
                })
            }));
    let pending_res = matches!(kind, Some("approval" | "question"))
        && body["resolution"]["state"].as_str() == Some("pending");
    let status_marker = kind == Some("status")
        && (body.get("threadGoal").is_some_and(|v| !v.is_null())
            || body.get("forkedFrom").is_some_and(|v| !v.is_null()));

    has_unsettled_helper
        || turn_running
        || tool_running
        || msg_running
        || pending_res
        || status_marker
}

fn map_body_links(body: &Value, mut link: impl FnMut(&str) -> String) -> Value {
    let kind = body["kind"].as_str();
    if kind == Some("turn") {
        if let Some(uid) = body["userItemId"].as_str() {
            let mut next = body.clone();
            next["userItemId"] = json!(link(uid));
            return next;
        }
        return body.clone();
    }
    if kind == Some("status") {
        if let Some(uid) = body["turnLifecycle"]["userItemId"].as_str() {
            let mut next = body.clone();
            next["turnLifecycle"]["userItemId"] = json!(link(uid));
            return next;
        }
        return body.clone();
    }
    if kind != Some("message") {
        return body.clone();
    }
    let Some(blocks) = body["blocks"].as_array() else {
        return body.clone();
    };
    let mut next_blocks = Vec::with_capacity(blocks.len());
    for block in blocks {
        match block["type"].as_str() {
            Some("tool-result") if block["fullOutputItemId"].is_string() => {
                let mut b = block.clone();
                let fid = block["fullOutputItemId"].as_str().unwrap_or("");
                b["fullOutputItemId"] = json!(link(fid));
                next_blocks.push(b);
            }
            Some("text") => {
                let mut b = block.clone();
                if let Some(uid) = block["usageLimitTurnItemId"].as_str() {
                    b["usageLimitTurnItemId"] = json!(link(uid));
                }
                if let Some(oid) = block["orcaStop"]["turnItemId"].as_str() {
                    b["orcaStop"]["turnItemId"] = json!(link(oid));
                }
                next_blocks.push(b);
            }
            _ => next_blocks.push(block.clone()),
        }
    }
    let mut next = body.clone();
    next["blocks"] = Value::Array(next_blocks);
    next
}
