use crate::ipc::ReadError;
use crate::journal_item::{
    parse_item_key, send_body_fingerprint, sha256_hex, submission_key, utf8_head, ParsedItemKey,
};
use crate::journal_rules::{
    classify_dispatch_rejection, dispatch_was_withdrawn, is_context_clear, is_queued_submission,
    is_root_item, read_failure_fact, read_turn, turn_outcome,
};
use crate::legacy_proof::{parse_queued_message_row_from_sql, ParsedQueuedMessageRow};
use crate::legacy_storage::is_sqlite_corruption;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::borrow::Borrow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::hash::Hash;

pub const JOURNAL_SCHEMA_VERSION: i64 = 4;
const JOURNAL_OUTCOME_FORMAT: i64 = 3;
const JOURNAL_OUTCOME_MARKER_VERSION: i64 = 6;
const FIRST_JOURNAL_SEQUENCE: i64 = 1;
const MAX_JOURNAL_APPLIED_SETTLEMENT_IDS: usize = 4096;
const MAX_JOURNAL_LIFECYCLE_BATCH_MUTATIONS: usize = 200;
const MAX_JOURNAL_LIFECYCLE_BATCH_BYTES: usize = 1_500_000;
const JOURNAL_DISPATCH_REASON_LIMIT_BYTES: usize = 16 * 1024;
const DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED: &str = "provider_ended_unanswered";
const HELD_DELIVERY_UNCONFIRMED: &str = "delivery_unconfirmed";
const PREFIX_ORDINAL: &str = "b";

#[derive(Debug, Clone)]
pub struct OrderedMap<K: Eq + Hash + Clone, V> {
    map: HashMap<K, V>,
    order: Vec<K>,
}

impl<K: Eq + Hash + Clone, V> Default for OrderedMap<K, V> {
    fn default() -> Self {
        Self {
            map: HashMap::new(),
            order: Vec::new(),
        }
    }
}

impl<K: Eq + Hash + Clone, V> OrderedMap<K, V> {
    pub fn insert(&mut self, key: K, val: V) {
        if !self.map.contains_key(&key) {
            self.order.push(key.clone());
        }
        self.map.insert(key, val);
    }

    pub fn remove<Q>(&mut self, key: &Q) -> Option<V>
    where
        K: Borrow<Q>,
        Q: ?Sized + Eq + Hash,
    {
        let removed = self.map.remove(key)?;
        self.order.retain(|k| k.borrow() != key);
        Some(removed)
    }

    pub fn get<Q>(&self, key: &Q) -> Option<&V>
    where
        K: Borrow<Q>,
        Q: ?Sized + Eq + Hash,
    {
        self.map.get(key)
    }

    pub fn get_mut<Q>(&mut self, key: &Q) -> Option<&mut V>
    where
        K: Borrow<Q>,
        Q: ?Sized + Eq + Hash,
    {
        self.map.get_mut(key)
    }

    pub fn contains_key<Q>(&self, key: &Q) -> bool
    where
        K: Borrow<Q>,
        Q: ?Sized + Eq + Hash,
    {
        self.map.contains_key(key)
    }

    pub fn clear(&mut self) {
        self.map.clear();
        self.order.clear();
    }

    pub fn len(&self) -> usize {
        self.map.len()
    }

    pub fn keys(&self) -> impl Iterator<Item = &K> {
        self.order.iter()
    }

    pub fn values(&self) -> impl Iterator<Item = &V> {
        self.order.iter().filter_map(|k| self.map.get(k))
    }

    pub fn iter(&self) -> impl Iterator<Item = (&K, &V)> {
        self.order
            .iter()
            .filter_map(|k| self.map.get(k).map(|v| (k, v)))
    }
}

#[derive(Debug, Clone)]
pub struct OrderedSet<K: Eq + Hash + Clone> {
    inner: OrderedMap<K, ()>,
}

impl<K: Eq + Hash + Clone> Default for OrderedSet<K> {
    fn default() -> Self {
        Self {
            inner: OrderedMap::default(),
        }
    }
}

impl<K: Eq + Hash + Clone> OrderedSet<K> {
    pub fn insert(&mut self, key: K) {
        self.inner.insert(key, ());
    }

    pub fn remove<Q>(&mut self, key: &Q) -> bool
    where
        K: Borrow<Q>,
        Q: ?Sized + Eq + Hash,
    {
        self.inner.remove(key).is_some()
    }

    pub fn contains<Q>(&self, key: &Q) -> bool
    where
        K: Borrow<Q>,
        Q: ?Sized + Eq + Hash,
    {
        self.inner.contains_key(key)
    }

    pub fn len(&self) -> usize {
        self.inner.len()
    }

    pub fn iter(&self) -> impl Iterator<Item = &K> {
        self.inner.keys()
    }

    pub fn oldest(&self) -> Option<&K> {
        self.inner.order.first()
    }
}

#[derive(Debug, Clone)]
pub struct JournalDamage {
    #[allow(dead_code)]
    pub sequence: i64,
    #[allow(dead_code)]
    pub cause: &'static str,
}

#[derive(Debug, Clone)]
pub struct OutcomeSource {
    pub generation: i64,
    pub through: i64,
    pub format: i64,
    pub prefix: i64,
    pub marker: i64,
}

#[derive(Debug, Clone)]
pub struct QueueClearMark {
    pub sequence: i64,
    pub operation_id: String,
    pub message_ids: Vec<String>,
    pub lifted: bool,
}

#[derive(Debug, Clone, Default)]
pub struct QueuePauseMarks {
    pub cleared: Option<QueueClearMark>,
    pub latest_stop: Option<Value>,
    pub manual_stop: Option<Option<Value>>,
    pub resumed_sequence: i64,
    pub reopened_sequence: i64,
}

impl QueuePauseMarks {
    fn manual_stop_effective(&self) -> Option<&Value> {
        match &self.manual_stop {
            Some(opt) => opt.as_ref(),
            None => self.latest_stop.as_ref().filter(|s| {
                s.get("event")
                    .and_then(|e| e.get("reason"))
                    .and_then(Value::as_str)
                    == Some("user-stop")
            }),
        }
    }

    fn stop_holds(&self, latest_accepted_turn_sequence: i64) -> bool {
        let Some(stop) = self.manual_stop_effective() else {
            return false;
        };
        let seq = stop.get("sequence").and_then(Value::as_i64).unwrap_or(0);
        seq > latest_accepted_turn_sequence.max(self.resumed_sequence)
    }
}

#[derive(Debug, Clone)]
pub struct InputEntry {
    pub context: Value,
    pub witness_card_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct InputCard {
    pub introduced: i64,
    pub baseline_coord: Option<Value>,
}

#[derive(Debug, Clone)]
pub enum InputSource {
    Submission(Value),
    OutcomeAdmission {
        seq: i64,
        item: Value,
        submission: Value,
        fence: i64,
    },
}

impl InputSource {
    pub fn sequence(&self) -> Option<i64> {
        match self {
            InputSource::Submission(row) => row.get("seq").and_then(Value::as_i64),
            InputSource::OutcomeAdmission { seq, .. } => Some(*seq),
        }
    }

    pub fn family(&self) -> Option<&str> {
        match self {
            InputSource::Submission(row) => row.get("queuedMessageId").and_then(Value::as_str),
            InputSource::OutcomeAdmission { submission, .. } => {
                submission.get("queuedMessageId").and_then(Value::as_str)
            }
        }
    }

    pub fn body(&self) -> Option<&Value> {
        match self {
            InputSource::Submission(row) => row.get("body"),
            InputSource::OutcomeAdmission { item, .. } => {
                let b = item.get("body")?;
                if b.get("kind").and_then(Value::as_str) == Some("message") {
                    Some(b)
                } else {
                    None
                }
            }
        }
    }

    pub fn scope(&self) -> Option<&Value> {
        match self {
            InputSource::Submission(row) => row.get("turnScope"),
            InputSource::OutcomeAdmission { .. } => None,
        }
    }

    pub fn fence(&self) -> i64 {
        match self {
            InputSource::Submission(row) => row.get("fence").and_then(Value::as_i64).unwrap_or(0),
            InputSource::OutcomeAdmission { fence, .. } => *fence,
        }
    }
}

#[derive(Debug, Clone)]
pub struct TurnSource {
    pub item: Value,
    pub failed_at: i64,
    pub witnessed_through: i64,
    pub ordinary: bool,
    pub relevant: bool,
}

#[derive(Debug, Clone, Default)]
pub struct NewestTurnState {
    pub boundary: i64,
    pub sources: HashMap<String, TurnSource>,
    pub reports: HashMap<String, i64>,
    pub evidence: HashMap<String, String>,
}

impl NewestTurnState {
    fn initialize_from_items(&mut self, state: &ReducerState) {
        self.boundary = state.last_sequence;
        let mut turns = Vec::new();
        for item in state.items.values() {
            if let Some(item_id) = item.get("itemId").and_then(Value::as_str) {
                self.index_item(state, item_id, Some(item), &mut HashSet::new());
                if is_turn_or_clear(item) {
                    turns.push(item.clone());
                }
            }
        }
        for item in &turns {
            self.place(Some(item), state.last_sequence);
        }
    }

    fn after_row(&mut self, state: &ReducerState, row: &Value) {
        let mut item_ids: Vec<&str> = Vec::new();
        match row.get("kind").and_then(Value::as_str) {
            Some("item") | Some("tombstone") => {
                if let Some(id) = row.get("itemId").and_then(Value::as_str) {
                    item_ids.push(id);
                }
            }
            Some("lifecycle-batch") => {
                if let Some(muts) = row.get("mutations").and_then(Value::as_array) {
                    for m in muts {
                        if let Some(id) = m.get("itemId").and_then(Value::as_str) {
                            item_ids.push(id);
                        }
                    }
                }
            }
            _ => {}
        }
        let seq = row.get("seq").and_then(Value::as_i64).unwrap_or(0);
        let mut touched = HashSet::new();
        for raw in item_ids {
            let item_id = state.aliases.get(raw).map(String::as_str).unwrap_or(raw);
            let item = state.items.get(item_id);
            if let Some(prior) = self.sources.get(item_id).cloned() {
                if !item.is_some_and(is_turn_or_clear) {
                    let anchor = self.anchor();
                    if anchor.is_none_or(|a| compare_turn_sources(&prior, a).is_ge()) {
                        self.boundary = seq;
                    }
                    self.sources.remove(item_id);
                }
            }
            self.index_item(state, item_id, item, &mut touched);
            if item.is_some_and(is_turn_or_clear) {
                touched.insert(item_id.to_owned());
            }
        }
        for id in touched {
            let item = state.items.get(&id);
            self.place(item, seq);
        }
    }

    fn anchor(&self) -> Option<&TurnSource> {
        self.sources
            .values()
            .filter(|s| s.ordinary)
            .max_by(|a, b| compare_turn_sources(a, b))
    }

    fn winner(&self) -> Option<&TurnSource> {
        self.sources
            .values()
            .filter(|s| s.relevant)
            .max_by(|a, b| compare_turn_sources(a, b))
    }

    pub fn failure(&self) -> i64 {
        let Some(winner) = self.winner() else {
            return 0;
        };
        if winner.failed_at == 0 {
            return 0;
        }
        let boundary = if self.boundary > winner.witnessed_through {
            self.boundary
        } else {
            0
        };
        winner.failed_at.max(boundary)
    }

    fn place(&mut self, item: Option<&Value>, at: i64) {
        let Some(item) = item else {
            return;
        };
        if !is_turn_or_clear(item) {
            return;
        }
        let Some(item_id) = item.get("itemId").and_then(Value::as_str) else {
            return;
        };
        let prior = self.sources.get(item_id);
        let cmd = is_command_turn_item(item);
        let failed = settled_turn_failure(item);
        let reported = self.reports.get(item_id).copied().unwrap_or(0) > 0;
        let failed_at = if failed && (!cmd || reported) {
            prior.map(|p| p.failed_at).filter(|&f| f > 0).unwrap_or(at)
        } else {
            0
        };
        let witnessed_through = if failed
            && prior.is_some_and(|p| p.failed_at > 0 && p.item.get("body") == item.get("body"))
        {
            prior.map_or(0, |p| p.witnessed_through)
        } else {
            0
        };
        self.sources.insert(
            item_id.to_owned(),
            TurnSource {
                item: item.clone(),
                failed_at,
                witnessed_through,
                ordinary: !cmd,
                relevant: !cmd || !failed || reported,
            },
        );
    }

    fn index_item(
        &mut self,
        state: &ReducerState,
        item_id: &str,
        item: Option<&Value>,
        touched: &mut HashSet<String>,
    ) {
        let report = item.and_then(reported_turn_item_id);
        let turn = report.map(|r| state.aliases.get(r).map(String::as_str).unwrap_or(r));
        let prior = self.evidence.get(item_id).cloned();
        if turn == prior.as_deref() {
            return;
        }
        if let Some(ref p) = prior {
            let count = self.reports.get(p).copied().unwrap_or(0) - 1;
            if count > 0 {
                self.reports.insert(p.clone(), count);
            } else {
                self.reports.remove(p);
            }
            touched.insert(p.clone());
        }
        if let Some(t) = turn {
            let count = self.reports.get(t).copied().unwrap_or(0) + 1;
            self.reports.insert(t.to_owned(), count);
            touched.insert(t.to_owned());
            self.evidence.insert(item_id.to_owned(), t.to_owned());
        } else {
            self.evidence.remove(item_id);
        }
    }
}

#[derive(Debug, Clone)]
pub struct IndexedCard {
    pub card: Value,
    pub introduced: i64,
    pub actionable: bool,
    pub released: bool,
}

#[derive(Debug, Clone, Default)]
pub struct LegacyOrderState {
    pub reconstructing: bool,
    pub base: i64,
    pub clock: i64,
    pub initialized: bool,
    pub failed: bool,
    pub pause_key: (Option<Value>, i64, Option<String>),
    pub cleared_ids: HashSet<String>,
    pub overlays: HashMap<String, Value>,
    pub unintroduced: HashSet<String>,
    pub current: HashMap<String, Value>,
    pub indexed: HashMap<String, IndexedCard>,
    pub released_entries: HashMap<String, (i64, i64)>, // message_id -> (position, introduced)
    pub released_since_pause: HashSet<String>,
    pub released_floor: i64,
}

impl LegacyOrderState {
    fn new() -> Self {
        Self {
            released_floor: i64::MIN,
            ..Default::default()
        }
    }

    fn lineage_at(&self, seq: i64) -> i64 {
        self.base + seq
    }

    fn lineage_observe(&mut self, seq: i64) {
        self.clock = self.clock.max(self.lineage_at(seq));
    }

    fn restore_frontier(
        &mut self,
        sequence: i64,
        input_entries: &OrderedMap<String, InputEntry>,
        input_cards: &OrderedMap<String, InputCard>,
    ) {
        let mut frontier = 0i64;
        for entry in input_entries.values() {
            if let Some(cut) = entry.context.get("cut").and_then(Value::as_i64) {
                frontier = frontier.max(cut);
            }
        }
        for card in input_cards.values() {
            frontier = frontier.max(card.introduced);
        }
        self.clock = frontier;
        self.base = frontier - sequence;
    }

    pub fn predecessors_position(
        &mut self,
        state: &mut ReducerState,
        submission_id: &str,
    ) -> Option<i64> {
        self.ensure(state);
        let entry = state.input_entries.get(submission_id)?;
        entry.witness_card_id.as_ref()?;
        let cut = entry
            .context
            .get("cut")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        if self.failed {
            return None;
        }
        let mut best: Option<i64> = None;
        for idx in self.indexed.values() {
            if !idx.released && idx.actionable && idx.introduced < cut {
                let pos = idx.card["position"].as_i64().unwrap_or(0);
                let is_cmd = idx.card["body"]
                    .get("command")
                    .is_some_and(|v| !v.is_null());
                if is_cmd {
                    // command check only needs to beat earlier command; position max comes from index
                }
                best = Some(best.map_or(pos, |b| b.max(pos)));
            }
        }
        if cut > self.released_floor {
            for (pos, intro) in self.released_entries.values() {
                if *intro < cut {
                    best = Some(best.map_or(*pos, |b| b.max(*pos)));
                }
            }
        } else {
            for id in &self.released_since_pause {
                if let Some((pos, intro)) = self.released_entries.get(id) {
                    if *intro < cut {
                        best = Some(best.map_or(*pos, |b| b.max(*pos)));
                    }
                }
            }
        }
        best
    }

    fn query_selected_command_card(&mut self, state: &ReducerState, cut: i64) -> Option<String> {
        if self.failed {
            return None;
        }
        let mut best: Option<(i64, String)> = None;
        for (id, idx) in &self.indexed {
            if !idx.released && idx.actionable && idx.introduced < cut {
                let is_cmd = idx.card["body"]
                    .get("command")
                    .is_some_and(|v| !v.is_null());
                if is_cmd {
                    let pos = idx.card["position"].as_i64().unwrap_or(0);
                    if best.as_ref().is_none_or(|(bpos, _)| pos < *bpos) {
                        best = Some((pos, id.clone()));
                    }
                }
            }
        }
        // check against non-command? No, JournalInputPlaceIndex tracks command separately!
        let _ = state;
        best.map(|(_, id)| id)
    }

    fn paused(&self, state: &ReducerState, card: &Value) -> bool {
        if card["state"].as_str() != Some("waiting") || !card["holdReason"].is_null() {
            return false;
        }
        let id = card["messageId"].as_str().unwrap_or("");
        if self.failed || self.cleared_ids.contains(id) {
            return true;
        }
        let queued_at = &card["queuedAt"];
        let q_epoch = queued_at.get("epoch").and_then(Value::as_str);
        let q_seq = queued_at.get("sequence").and_then(Value::as_i64);
        let lifted = state
            .latest_accepted_turn_sequence
            .max(state.queue_pause_marks.resumed_sequence);
        let mut pauses: Vec<i64> = Vec::new();
        if state
            .queue_pause_marks
            .stop_holds(state.latest_accepted_turn_sequence)
        {
            if let Some(stop) = state.queue_pause_marks.manual_stop_effective() {
                if let Some(s) = stop.get("sequence").and_then(Value::as_i64) {
                    pauses.push(s);
                }
            }
        }
        if state.queue_pause_marks.reopened_sequence > lifted {
            pauses.push(state.queue_pause_marks.reopened_sequence);
        }
        pauses.into_iter().any(|since_seq| match (q_epoch, q_seq) {
            (Some(ep), Some(sq)) => ep != state.epoch || sq < since_seq,
            _ => true,
        })
    }

    fn ensure(&mut self, state: &ReducerState) {
        let failed = {
            let f = state.newest_turn.failure();
            f > 0 && f >= state.queue_pause_marks.resumed_sequence
        };
        self.failed = failed;
        let lifted = state
            .latest_accepted_turn_sequence
            .max(state.queue_pause_marks.resumed_sequence);
        let stop = if state
            .queue_pause_marks
            .stop_holds(state.latest_accepted_turn_sequence)
        {
            state.queue_pause_marks.manual_stop_effective().cloned()
        } else {
            None
        };
        let reopened = if state.queue_pause_marks.reopened_sequence > lifted {
            state.queue_pause_marks.reopened_sequence
        } else {
            0
        };
        let cleared_key = state.queue_pause_marks.cleared.as_ref().and_then(|c| {
            if !c.lifted && c.sequence > lifted {
                Some(serde_json::to_string(&c.message_ids).unwrap_or_default())
            } else {
                None
            }
        });
        let key = (stop, reopened, cleared_key);
        let first = !self.initialized;
        if first || key != self.pause_key {
            self.pause_key = key;
            self.cleared_ids = state
                .queue_pause_marks
                .cleared
                .as_ref()
                .filter(|c| !c.lifted && c.sequence > lifted)
                .map(|c| c.message_ids.iter().cloned().collect())
                .unwrap_or_default();
            if first {
                self.initialized = true;
                let overlay_vals: Vec<Value> = self.overlays.values().cloned().collect();
                for card in overlay_vals {
                    let id = card["messageId"].as_str().unwrap_or("");
                    if !state.queue_cards.contains_key(&id.to_owned()) {
                        self.index_card(state, &card);
                    }
                }
                let card_vals: Vec<Value> = state.queue_cards.values().cloned().collect();
                for card in card_vals {
                    self.index_card(state, &card);
                }
            } else {
                self.released_floor = self.lineage_at(state.last_sequence);
                self.released_since_pause.clear();
                let current_vals: Vec<Value> = self.current.values().cloned().collect();
                for card in current_vals {
                    self.index_card(state, &card);
                }
            }
        }
    }

    fn refresh_current(&mut self, state: &ReducerState, card: &Value) {
        let id = card["messageId"].as_str().unwrap_or("").to_owned();
        if is_live_queue_card(card, &state.submissions) {
            self.current.insert(id, card.clone());
        } else {
            self.current.remove(&id);
        }
    }

    fn index_card(&mut self, state: &ReducerState, card: &Value) {
        let id = card["messageId"].as_str().unwrap_or("").to_owned();
        if let Some(prior) = self.indexed.get(&id) {
            if prior.released {
                self.released_entries.remove(&id);
                self.released_since_pause.remove(&id);
            }
        }
        self.refresh_current(state, card);
        let st = card["state"].as_str().unwrap_or("");
        let pos = card["position"].as_i64().unwrap_or(0);
        let attempt = card
            .get("consumedAs")
            .and_then(Value::as_str)
            .and_then(|aid| state.submissions.get(&aid.to_owned()));
        let cleared = self.cleared_ids.contains(&id);
        let actionable = !cleared
            && st == "waiting"
            && card["holdReason"].is_null()
            && !self.paused(state, card);
        let handoff = attempt.is_some_and(is_queued_submission);
        let known = state.input_cards.get(&id).map(|c| c.introduced);
        let introduced = known.unwrap_or_else(|| self.lineage_at(state.last_sequence));
        let released = known.is_none() && !self.current.contains_key(&id);
        if released && st != "withdrawn" {
            self.released_entries.insert(id.clone(), (pos, introduced));
            self.released_since_pause.insert(id.clone());
        }
        if st == "withdrawn" {
            self.indexed.remove(&id);
            return;
        }
        let _ = handoff;
        self.indexed.insert(
            id,
            IndexedCard {
                card: card.clone(),
                introduced,
                actionable,
                released,
            },
        );
    }

    fn release_card(&mut self, id: &str) {
        let Some(prior) = self.indexed.get(id).cloned() else {
            return;
        };
        if prior.released {
            return;
        }
        if prior.card["state"].as_str() != Some("withdrawn") {
            let pos = prior.card["position"].as_i64().unwrap_or(0);
            self.released_entries
                .insert(id.to_owned(), (pos, prior.introduced));
            self.released_since_pause.insert(id.to_owned());
        }
        self.indexed.insert(
            id.to_owned(),
            IndexedCard {
                released: true,
                ..prior
            },
        );
    }

    fn overlay(&mut self, state: &ReducerState, rows: &[Value]) {
        if rows.is_empty() && self.overlays.is_empty() {
            return;
        }
        self.ensure(state);
        let mut next = HashMap::new();
        for card in rows {
            if let Some(id) = card["messageId"].as_str() {
                next.insert(id.to_owned(), card.clone());
            }
        }
        let old_overlays: Vec<Value> = self.overlays.values().cloned().collect();
        for card in old_overlays {
            let id = card["messageId"].as_str().unwrap_or("").to_owned();
            if !next.contains_key(&id) && !state.queue_cards.contains_key(&id) {
                let mut withdrawn = card.clone();
                withdrawn["state"] = json!("withdrawn");
                self.index_card(state, &withdrawn);
                self.unintroduced.remove(&id);
            }
        }
        self.overlays = next;
        for card in rows {
            let id = card["messageId"].as_str().unwrap_or("").to_owned();
            if !state.queue_cards.contains_key(&id) {
                if !state.input_cards.contains_key(&id) {
                    self.unintroduced.insert(id);
                }
                self.index_card(state, card);
            }
        }
    }
}

#[derive(Debug, Clone)]
pub struct ReducerState {
    pub session_id: String,
    pub epoch: String,
    pub context_boundary: i64,
    pub last_sequence: i64,
    pub last_activity_at: i64,
    pub oldest_sequence: i64,
    pub highest_fence: i64,
    pub derived_turn_scope: Option<String>,
    pub latest_accepted_turn_sequence: i64,
    pub items: OrderedMap<String, Value>,
    pub item_fences: OrderedMap<String, i64>,
    pub item_execution_owners: OrderedMap<String, i64>,
    pub provider_activity_at: OrderedMap<i64, i64>,
    pub tombstones: OrderedMap<String, i64>,
    pub removed_turn_ids: OrderedSet<String>,
    pub submissions: OrderedMap<String, Value>,
    pub receipts: OrderedMap<String, Value>,
    pub aliases: OrderedMap<String, String>,
    pub item_echoes: OrderedMap<String, Value>,
    pub applied_settlement_ids: OrderedSet<String>,
    pub stopped_history_carried: OrderedMap<String, Vec<String>>,
    pub queued_hand_off_places: OrderedMap<String, Value>,
    pub normalized_hand_offs: OrderedSet<String>,
    pub queue_cards: OrderedMap<String, Value>,
    pub queue_revision: i64,
    pub queue_pause_marks: QueuePauseMarks,
    pub input_entries: OrderedMap<String, InputEntry>,
    pub input_cards: OrderedMap<String, InputCard>,
    pub history_origin: Option<Value>,

    // Inputs / observations / evidence
    pub input_sources: OrderedMap<String, InputSource>,
    pub input_rejections: HashMap<String, Value>, // event dispatch row OR normalized submission
    pub input_presentations: HashSet<String>,
    pub input_handovers: HashMap<String, Value>,
    pub input_echoes: HashSet<String>,
    pub input_candidates: HashSet<String>,
    pub input_ends: OrderedMap<String, Value>,
    pub input_ended: HashSet<String>,

    // Evidence / links / claims
    pub ordinals: HashMap<String, usize>,
    pub next_ordinal: usize,
    pub person_accepted_sequence: i64,
    pub accepted_handover_at: i64,
    pub kept_cards: HashMap<String, HashSet<String>>,
    pub kept_by_sub: HashMap<String, String>,
    pub linked_families: HashMap<String, Vec<(String, i64)>>, // family -> (id, seq)
    pub sub_family: HashMap<String, String>,
    pub echo_fingerprints: OrderedMap<String, String>,
    pub retired_echo_claims: HashSet<(String, String)>, // (fingerprint, id)
    pub newest_turn: NewestTurnState,
    pub legacy: Option<LegacyOrderState>,
}

impl ReducerState {
    pub fn new(session_id: &str, epoch: &str) -> Self {
        Self {
            session_id: session_id.to_owned(),
            epoch: epoch.to_owned(),
            context_boundary: 1,
            last_sequence: 0,
            last_activity_at: 0,
            oldest_sequence: 1,
            highest_fence: 0,
            derived_turn_scope: None,
            latest_accepted_turn_sequence: 0,
            items: OrderedMap::default(),
            item_fences: OrderedMap::default(),
            item_execution_owners: OrderedMap::default(),
            provider_activity_at: OrderedMap::default(),
            tombstones: OrderedMap::default(),
            removed_turn_ids: OrderedSet::default(),
            submissions: OrderedMap::default(),
            receipts: OrderedMap::default(),
            aliases: OrderedMap::default(),
            item_echoes: OrderedMap::default(),
            applied_settlement_ids: OrderedSet::default(),
            stopped_history_carried: OrderedMap::default(),
            queued_hand_off_places: OrderedMap::default(),
            normalized_hand_offs: OrderedSet::default(),
            queue_cards: OrderedMap::default(),
            queue_revision: 0,
            queue_pause_marks: QueuePauseMarks::default(),
            input_entries: OrderedMap::default(),
            input_cards: OrderedMap::default(),
            history_origin: None,
            input_sources: OrderedMap::default(),
            input_rejections: HashMap::new(),
            input_presentations: HashSet::new(),
            input_handovers: HashMap::new(),
            input_echoes: HashSet::new(),
            input_candidates: HashSet::new(),
            input_ends: OrderedMap::default(),
            input_ended: HashSet::new(),
            ordinals: HashMap::new(),
            next_ordinal: 0,
            person_accepted_sequence: 0,
            accepted_handover_at: 0,
            kept_cards: HashMap::new(),
            kept_by_sub: HashMap::new(),
            linked_families: HashMap::new(),
            sub_family: HashMap::new(),
            echo_fingerprints: OrderedMap::default(),
            retired_echo_claims: HashSet::new(),
            newest_turn: NewestTurnState::default(),
            legacy: None,
        }
    }

    pub fn input_ordinal(&self, id: &str) -> Option<usize> {
        self.ordinals.get(id).copied()
    }

    fn seed_person_acceptance(&mut self, seq: i64) {
        self.person_accepted_sequence = self.person_accepted_sequence.max(seq);
    }

    fn refresh_link(&mut self, id: &str) {
        let entry = self.submissions.get(&id.to_owned()).cloned();
        let source = self.input_sources.get(&id.to_owned()).cloned();
        if let Some(ref e) = entry {
            if e["dispatchState"].as_str() == Some("accepted") {
                let seq = self
                    .items
                    .get(&submission_key(id))
                    .and_then(|i| i["sequence"].as_i64())
                    .unwrap_or(0);
                self.accepted_handover_at = self.accepted_handover_at.max(seq);
            }
        }
        let link = entry.as_ref().and_then(|e| {
            e.get("queuedMessageId")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .or_else(|| source.as_ref().and_then(|s| s.family()).map(str::to_owned))
        });
        let seq = source.as_ref().and_then(|s| s.sequence()).unwrap_or(0);
        let prior = self.sub_family.get(id).cloned();
        if prior != link {
            if let Some(ref p) = prior {
                if let Some(vec) = self.linked_families.get_mut(p) {
                    vec.retain(|(mid, _)| mid != id);
                    if vec.is_empty() {
                        self.linked_families.remove(p);
                    }
                }
                self.sub_family.remove(id);
            }
        }
        if let (Some(l), Some(_)) = (link, entry) {
            let vec = self.linked_families.entry(l.clone()).or_default();
            if let Some(slot) = vec.iter_mut().find(|(mid, _)| mid == id) {
                slot.1 = seq;
            } else {
                vec.push((id.to_owned(), seq));
            }
            self.sub_family.insert(id.to_owned(), l);
        }
    }

    fn family_original(&self, family: &str) -> Option<&Value> {
        let vec = self.linked_families.get(family)?;
        let (id, _) = vec.iter().max_by_key(|(_, seq)| *seq)?;
        self.submissions.get(id)
    }

    fn refresh_input_candidate(&mut self, id: &str) {
        let send = self.submissions.get(&id.to_owned());
        let family = self
            .input_sources
            .get(&id.to_owned())
            .and_then(|s| s.family())
            .map(str::to_owned);
        let ds = send.and_then(|s| s["dispatchState"].as_str());
        let keep = send.is_some()
            && matches!(ds, Some("pending") | Some("unknown"))
            && match family {
                None => true,
                Some(ref f) => {
                    self.family_original(f)
                        .and_then(|o| o["clientMessageId"].as_str())
                        == Some(id)
                }
            };
        if keep {
            self.input_candidates.insert(id.to_owned());
        } else {
            self.input_candidates.remove(id);
        }
    }

    fn refresh_kept_card(&mut self, id: &str, entry: Option<&Value>) {
        let next_kept = entry
            .and_then(|e| e.get("keptAsQueuedMessageId").and_then(Value::as_str))
            .map(str::to_owned);
        let old_kept = self.kept_by_sub.get(id).cloned();
        if old_kept != next_kept {
            if let Some(ref ok) = old_kept {
                if let Some(set) = self.kept_cards.get_mut(ok) {
                    set.remove(id);
                    if set.is_empty() {
                        self.kept_cards.remove(ok);
                    }
                }
                self.kept_by_sub.remove(id);
            }
            if let Some(nk) = next_kept {
                self.kept_cards
                    .entry(nk.clone())
                    .or_default()
                    .insert(id.to_owned());
                self.kept_by_sub.insert(id.to_owned(), nk);
            }
        }
    }

    fn refresh_echo_claim(&mut self, id: &str) {
        let sub_key = submission_key(id);
        let member_fp = self
            .submissions
            .get(&id.to_owned())
            .filter(|_| self.ordinals.contains_key(id) && self.items.contains_key(&sub_key))
            .and_then(|e| e["payloadFingerprint"].as_str().map(str::to_owned));
        let prior = self.echo_fingerprints.get(&id.to_owned()).cloned();
        if let Some(p) = prior {
            if Some(&p) != member_fp.as_ref() {
                self.echo_fingerprints.remove(&id.to_owned());
                self.retired_echo_claims.remove(&(p, id.to_owned()));
            }
        }
        if let Some(fp) = member_fp {
            self.echo_fingerprints.insert(id.to_owned(), fp);
        }
    }

    fn refresh_after(&mut self, id: &str) {
        let entry = self.submissions.get(&id.to_owned()).cloned();
        if entry.is_some() && !self.ordinals.contains_key(id) {
            let ord = self.next_ordinal;
            self.next_ordinal += 1;
            self.ordinals.insert(id.to_owned(), ord);
        }
        if entry.is_none() {
            self.ordinals.remove(id);
        }
        self.refresh_kept_card(id, entry.as_ref());
        self.refresh_echo_claim(id);
        self.refresh_link(id);
        if let Some(ref e) = entry {
            if e["dispatchState"].as_str() == Some("accepted") && self.submission_is_personal(e) {
                let acc_seq = e["acceptedSequence"].as_i64().unwrap_or(0);
                self.seed_person_acceptance(acc_seq);
            }
        }
        if let Some(qm) = entry
            .as_ref()
            .and_then(|e| e.get("queuedMessageId").and_then(Value::as_str))
        {
            if let Some(card) = self.queue_cards.get(&qm.to_owned()).cloned() {
                if card["consumedAs"].as_str() == Some(id) {
                    if let Some(mut legacy) = self.legacy.take() {
                        legacy.index_card(self, &card);
                        self.legacy = Some(legacy);
                    }
                }
            }
        }
    }

    pub fn submission_is_personal(&self, submission: &Value) -> bool {
        if let Some(qm) = submission.get("queuedMessageId").and_then(Value::as_str) {
            let Some(card) = self.queue_cards.get(&qm.to_owned()) else {
                return false;
            };
            let unattended = card.get("unattended").and_then(Value::as_bool) == Some(true);
            let has_from = card["body"].get("from").is_some_and(|v| !v.is_null());
            return !unattended && !has_from;
        }
        let source_kind = submission
            .get("source")
            .and_then(|s| s.get("kind"))
            .and_then(Value::as_str);
        source_kind == Some("user")
            || (submission.get("source").is_none()
                && submission.get("origin").and_then(Value::as_str) == Some("client"))
    }

    pub fn legacy_submission_is_personal(&self, submission: &Value) -> bool {
        let Some(qm) = submission.get("queuedMessageId").and_then(Value::as_str) else {
            return self.submission_is_personal(submission);
        };
        if self.queue_cards.contains_key(&qm.to_owned()) {
            return self.submission_is_personal(submission);
        }
        let Some(id) = submission["clientMessageId"].as_str() else {
            return false;
        };
        let Some(admission) = self.input_sources.get(&id.to_owned()) else {
            return false;
        };
        let (ep, req_qm, origin, has_source, fp, seq, has_from) = match admission {
            InputSource::Submission(row) => (
                row.get("epoch").and_then(Value::as_str),
                row.get("queuedMessageId").and_then(Value::as_str),
                row.get("origin").and_then(Value::as_str),
                row.get("source").is_some(),
                row.get("payloadFingerprint").and_then(Value::as_str),
                row.get("seq").and_then(Value::as_i64),
                row["body"].get("from").is_some_and(|v| !v.is_null()),
            ),
            InputSource::OutcomeAdmission {
                seq,
                item,
                submission: s,
                ..
            } => (
                Some(self.epoch.as_str()),
                s.get("queuedMessageId").and_then(Value::as_str),
                s.get("origin").and_then(Value::as_str),
                s.get("source").is_some(),
                s.get("payloadFingerprint").and_then(Value::as_str),
                Some(*seq),
                item["body"].get("from").is_some_and(|v| !v.is_null()),
            ),
        };
        ep == Some(self.epoch.as_str())
            && req_qm == Some(qm)
            && origin == Some("client")
            && !has_source
            && fp == submission.get("payloadFingerprint").and_then(Value::as_str)
            && seq == submission.get("acceptedSequence").and_then(Value::as_i64)
            && admission.body().is_some()
            && !has_from
    }

    pub fn presentation_member(&self, item_id: &str) -> bool {
        if self.input_rejections.is_empty() {
            return true;
        }
        match parse_item_key(item_id) {
            Some(ParsedItemKey::Orca {
                client_message_id: cid,
            }) => {
                !self.input_rejections.contains_key(&cid) || self.input_presentations.contains(&cid)
            }
            _ => true,
        }
    }

    pub fn derived_scope_for(&self, body: &Value) -> Value {
        if self.derived_turn_scope.is_none() || read_turn(body).is_some() {
            json!({ "kind": "thread" })
        } else {
            json!({ "kind": "turn", "turnItemId": self.derived_turn_scope })
        }
    }

    fn observe_derived_turn_scope(
        &mut self,
        item_id: &str,
        root: bool,
        before: Option<&Value>,
        after: Option<&Value>,
    ) {
        if after.is_some_and(is_context_clear) {
            self.derived_turn_scope = None;
            return;
        }
        let turn = after.and_then(read_turn);
        if before.is_none() && turn.is_some() && root {
            self.derived_turn_scope = Some(item_id.to_owned());
            return;
        }
        if self.derived_turn_scope.as_deref() == Some(item_id) {
            let was_running =
                before.and_then(read_turn).and_then(|t| t["state"].as_str()) == Some("running");
            let is_running = turn.and_then(|t| t["state"].as_str()) == Some("running");
            if was_running && !is_running {
                self.derived_turn_scope = None;
            }
        }
    }
}

pub enum RestoreErr {
    Newer(i64),
    Damage(JournalDamage),
    Fatal(ReadError),
}

impl From<rusqlite::Error> for RestoreErr {
    fn from(e: rusqlite::Error) -> Self {
        RestoreErr::Fatal(ReadError::Sqlite(e))
    }
}

impl From<ReadError> for RestoreErr {
    fn from(e: ReadError) -> Self {
        RestoreErr::Fatal(e)
    }
}

pub struct JournalLoad {
    pub state: ReducerState,
    pub newer: Option<i64>,
    pub damage: Option<JournalDamage>,
}

pub fn restore_journal(
    db: &Connection,
    session_id: &str,
) -> Result<Option<JournalLoad>, ReadError> {
    let Some(epoch) = read_journal_session_epoch(db, session_id)? else {
        return Ok(None);
    };
    let empty = ReducerState::new(session_id, &epoch);
    match restore_journal_inner(db, session_id, &epoch) {
        Ok(load) => Ok(Some(load)),
        Err(RestoreErr::Newer(seq)) => Ok(Some(JournalLoad {
            state: empty,
            newer: Some(seq),
            damage: None,
        })),
        Err(RestoreErr::Damage(d)) => Ok(Some(JournalLoad {
            state: empty,
            newer: None,
            damage: Some(d),
        })),
        Err(RestoreErr::Fatal(e)) => Err(e),
    }
}

fn restore_journal_inner(
    db: &Connection,
    session_id: &str,
    epoch: &str,
) -> Result<JournalLoad, RestoreErr> {
    let source = journal_outcome_source(db, session_id, epoch)?;
    let Some(source) = source else {
        let mut loaded = fold_journal_from_state(
            db,
            ReducerState::new(session_id, epoch),
            i64::MAX,
            false,
            false,
        )?;
        if loaded.newer.is_none() && loaded.damage.is_none() {
            let subs: Vec<Value> = loaded.state.submissions.values().cloned().collect();
            let cards = read_legacy_cards_map(db, session_id, &loaded.state.submissions)?;
            let mut max_seq = loaded.state.person_accepted_sequence;
            for input in subs {
                if input["dispatchState"].as_str() == Some("accepted")
                    && submission_personal_for_restore(db, &loaded.state, None, &cards, &input)?
                {
                    max_seq = max_seq.max(input["acceptedSequence"].as_i64().unwrap_or(0));
                }
            }
            loaded.state.seed_person_acceptance(max_seq);
        }
        return Ok(loaded);
    };

    let mut baseline: Option<ReducerState> = None;
    let mut accepted_prefix: HashMap<String, Value> = HashMap::new();
    let mut prefix_revisions: Option<HashMap<String, i64>> = None;

    if source.prefix > 0 {
        let mut prefix = fold_journal_from_state(
            db,
            ReducerState::new(session_id, epoch),
            source.prefix,
            source.marker == 5,
            true,
        )?;
        if prefix.newer.is_some()
            || prefix.damage.is_some()
            || prefix.state.last_sequence != source.prefix
        {
            let gap = JournalDamage {
                sequence: prefix.state.last_sequence + 1,
                cause: "sequence-gap",
            };
            prefix.damage = if prefix.newer.is_some() {
                None
            } else {
                Some(prefix.damage.unwrap_or(gap))
            };
            return Ok(prefix);
        }
        let mut revs = HashMap::new();
        for (id, sub) in prefix.state.submissions.iter() {
            if sub["dispatchState"].as_str() == Some("accepted") {
                accepted_prefix.insert(id.clone(), sub.clone());
            }
            let key = submission_key(id);
            let rev = prefix
                .state
                .items
                .get(&key)
                .and_then(|it| it["revision"].as_i64())
                .or_else(|| prefix.state.tombstones.get(&key).copied())
                .unwrap_or(0);
            revs.insert(key, rev);
        }
        prefix_revisions = Some(revs);
        baseline = Some(prefix.state);
    }

    let mut state = read_journal_outcomes(db, session_id, epoch, &source, baseline)?;
    if source.marker == 5 && source.prefix > 0 {
        let obs = fold_journal_from_state(
            db,
            ReducerState::new(session_id, epoch),
            source.prefix,
            false,
            false,
        )?;
        if obs.newer.is_some() || obs.damage.is_some() {
            return Ok(obs);
        }
        state.input_sources = obs.state.input_sources;
        state.input_rejections = obs.state.input_rejections;
        state.input_presentations = obs.state.input_presentations;
        state.input_handovers = obs.state.input_handovers;
        state.input_echoes = obs.state.input_echoes;
        state.input_candidates.clear();
        state.input_ends = obs.state.input_ends;
        state.input_ended = obs.state.input_ended;
        accepted_prefix = obs
            .state
            .submissions
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
    }
    restore_retained_inputs(
        db,
        &mut state,
        &source,
        prefix_revisions.as_ref(),
        &accepted_prefix,
    )?;
    restore_historical_person_acceptance(db, &mut state, &source)?;
    Ok(JournalLoad {
        state,
        newer: None,
        damage: None,
    })
}

pub fn read_journal_session_epoch(
    db: &Connection,
    session_id: &str,
) -> Result<Option<String>, ReadError> {
    Ok(db
        .prepare_cached("SELECT epoch FROM journal_sessions WHERE session_id = ?")?
        .query_row([session_id], |r| r.get(0))
        .optional()?)
}

pub fn journal_outcome_source(
    db: &Connection,
    session_id: &str,
    epoch: &str,
) -> Result<Option<OutcomeSource>, RestoreErr> {
    if read_journal_session_epoch(db, session_id)?.as_deref() != Some(epoch) {
        return Err(RestoreErr::Fatal(ReadError::Message(
            "the chat epoch changed".to_owned(),
        )));
    }
    let row: Option<(Value, Value, Value, Value)> = db
        .prepare_cached(
            "SELECT generation, format, through_seq, prefix_seq FROM journal_outcome_epochs
             WHERE session_id = ? AND epoch = ?",
        )?
        .query_row([session_id, epoch], |r| {
            Ok((
                val_ref_to_json(r.get_ref(0)?),
                val_ref_to_json(r.get_ref(1)?),
                val_ref_to_json(r.get_ref(2)?),
                val_ref_to_json(r.get_ref(3)?),
            ))
        })
        .optional()?;
    let Some((g_v, f_v, t_v, p_v)) = row else {
        return Ok(None);
    };
    let (Some(generation), Some(format), Some(through), Some(prefix)) =
        (g_v.as_i64(), f_v.as_i64(), t_v.as_i64(), p_v.as_i64())
    else {
        return Err(RestoreErr::Damage(JournalDamage {
            sequence: 1,
            cause: "unparseable-row",
        }));
    };
    if format > JOURNAL_OUTCOME_FORMAT {
        return Err(RestoreErr::Newer(1));
    }
    let mut stmt = db.prepare_cached(
        "SELECT seq, row_json FROM journal_rows WHERE session_id = ? AND epoch = ? AND seq > ?
         ORDER BY seq LIMIT 2",
    )?;
    let markers: Vec<(i64, String)> = stmt
        .query_map(params![session_id, epoch, prefix], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    if markers.len() > 1 {
        return Err(RestoreErr::Newer(1));
    }
    let version = markers
        .first()
        .filter(|(seq, _)| *seq == prefix + 1)
        .and_then(|(_, raw)| serde_json::from_str::<Value>(raw).ok())
        .and_then(|v| v.get("v").and_then(Value::as_i64));
    if let Some(ver) = version {
        if ver > JOURNAL_OUTCOME_MARKER_VERSION {
            return Err(RestoreErr::Newer(1));
        }
    }
    match version {
        Some(5) => Ok(Some(OutcomeSource {
            generation,
            through,
            format,
            prefix,
            marker: 5,
        })),
        Some(6) => Ok(Some(OutcomeSource {
            generation,
            through,
            format,
            prefix,
            marker: 6,
        })),
        _ => Err(RestoreErr::Damage(JournalDamage {
            sequence: 1,
            cause: "unparseable-row",
        })),
    }
}

fn val_ref_to_json(v: rusqlite::types::ValueRef<'_>) -> Value {
    match v {
        rusqlite::types::ValueRef::Null => Value::Null,
        rusqlite::types::ValueRef::Integer(i) => json!(i),
        rusqlite::types::ValueRef::Real(f) => json!(f),
        rusqlite::types::ValueRef::Text(b) => json!(String::from_utf8_lossy(b)),
        rusqlite::types::ValueRef::Blob(_) => Value::Null,
    }
}

fn fold_journal_from_state(
    db: &Connection,
    mut state: ReducerState,
    through: i64,
    marker5: bool,
    defer_native_cleanup: bool,
) -> Result<JournalLoad, ReadError> {
    let mut legacy = state.legacy.take().unwrap_or_default();
    legacy.reconstructing = true;
    state.legacy = Some(legacy);

    let mut expected_seq = state.last_sequence + 1;
    let mut damage: Option<JournalDamage> = None;
    let mut anchored = state.last_sequence > 0;
    let mut newer: Option<i64> = None;
    let mut empty = true;

    let mut after_seq = if state.last_sequence == 0 {
        i64::MIN
    } else {
        state.last_sequence
    };
    let mut stmt = db.prepare_cached(
        "SELECT seq, ts, row_json FROM journal_rows
         WHERE session_id = ? AND epoch = ? AND seq > ? ORDER BY seq ASC LIMIT 128",
    )?;
    let source_annotations = !marker5;

    'outer: loop {
        let rows: Vec<(i64, i64, String)> = stmt
            .query_map(params![state.session_id, state.epoch, after_seq], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let page_len = rows.len();
        for (seq, ts, row_json) in &rows {
            if *seq > through {
                break 'outer;
            }
            empty = false;
            match parse_journal_row(row_json, source_annotations) {
                ParsedRow::Unreadable => {
                    newer = Some(*seq);
                    break 'outer;
                }
                ParsedRow::Malformed => {
                    if damage.is_none() {
                        damage = Some(JournalDamage {
                            sequence: *seq,
                            cause: "unparseable-row",
                        });
                    }
                    continue;
                }
                ParsedRow::Ok(row) => {
                    if row["seq"].as_i64() != Some(*seq) {
                        if damage.is_none() {
                            damage = Some(JournalDamage {
                                sequence: *seq,
                                cause: "misnumbered-row",
                            });
                        }
                        continue;
                    }
                    if damage.is_some() {
                        continue;
                    }
                    if row["seq"].as_i64() != Some(expected_seq) {
                        let cause = if expected_seq == FIRST_JOURNAL_SEQUENCE {
                            "no-epoch-row"
                        } else {
                            "sequence-gap"
                        };
                        damage = Some(JournalDamage {
                            sequence: expected_seq,
                            cause,
                        });
                        continue;
                    }
                    expected_seq += 1;
                    if *seq == FIRST_JOURNAL_SEQUENCE && row["kind"].as_str() != Some("epoch") {
                        damage = Some(JournalDamage {
                            sequence: *seq,
                            cause: "no-epoch-row",
                        });
                        continue;
                    }
                    anchored = true;
                    if marker5 {
                        apply_marker5_journal_row(&mut state, &row, *ts);
                    } else {
                        apply_journal_row(&mut state, &row, *ts);
                    }
                }
            }
        }
        if page_len < 128 {
            break;
        }
        after_seq = rows.last().map_or(after_seq, |r| r.0);
    }

    if !defer_native_cleanup {
        let cards = read_legacy_cards_list(db, &state.session_id, &state)?;
        if let Some(mut legacy) = state.legacy.take() {
            legacy.overlay(&state, &cards);
            state.legacy = Some(legacy);
        }
        finish_reconstruction(&mut state);
        if let Some(mut legacy) = state.legacy.take() {
            legacy.restore_frontier(
                state.last_sequence,
                &state.input_entries,
                &state.input_cards,
            );
            state.legacy = Some(legacy);
        }
    }
    state.oldest_sequence = FIRST_JOURNAL_SEQUENCE;
    let found = damage.or({
        if anchored || empty {
            None
        } else {
            Some(JournalDamage {
                sequence: FIRST_JOURNAL_SEQUENCE,
                cause: "no-epoch-row",
            })
        }
    });
    Ok(JournalLoad {
        state,
        newer,
        damage: if newer.is_some() { None } else { found },
    })
}

fn finish_reconstruction(state: &mut ReducerState) {
    let Some(mut legacy) = state.legacy.take() else {
        return;
    };
    legacy.reconstructing = false;
    let ids: Vec<String> = state.input_cards.keys().cloned().collect();
    for id in ids {
        let keep = current_input_identity(state, &id, legacy.overlays.contains_key(&id));
        if !keep {
            legacy.release_card(&id);
            state.input_cards.remove(&id);
        } else if let Some(c) = state.input_cards.get_mut(&id) {
            c.baseline_coord = None;
        }
    }
    state.legacy = Some(legacy);
}

pub fn current_input_identity(state: &ReducerState, id: &str, has_overlay: bool) -> bool {
    if let Some(card) = state.queue_cards.get(&id.to_owned()) {
        let st = card["state"].as_str();
        matches!(st, Some("waiting") | Some("returned"))
            || (st == Some("dispatched")
                && card
                    .get("consumedAs")
                    .and_then(Value::as_str)
                    .and_then(|c| state.submissions.get(&c.to_owned()))
                    .is_some_and(|s| s["dispatchState"].as_str() == Some("pending")))
    } else {
        has_overlay
    }
}

enum ParsedRow {
    Ok(Value),
    Unreadable,
    Malformed,
}

fn is_journal_tag(v: &Value) -> bool {
    v.as_str().is_some_and(|s| !s.trim().is_empty())
}

fn parse_journal_row(line: &str, source_annotations: bool) -> ParsedRow {
    let Ok(Value::Object(mut obj)) = serde_json::from_str::<Value>(line) else {
        return ParsedRow::Malformed;
    };
    let Some(ver) = obj.get("v").and_then(Value::as_i64) else {
        return ParsedRow::Malformed;
    };
    if ver < 1 {
        return ParsedRow::Malformed;
    }
    let kind_str = obj.get("kind").and_then(Value::as_str).map(str::to_owned);
    if ver > JOURNAL_SCHEMA_VERSION {
        return ParsedRow::Unreadable;
    }
    if let Some(ref k) = kind_str {
        if is_known_row_kind(k) && row_declares_more(&obj, k, source_annotations) {
            return ParsedRow::Unreadable;
        }
    }
    obj.insert("v".to_owned(), json!(JOURNAL_SCHEMA_VERSION));
    drop_unusable_row_annotations(&mut obj);
    let verdict = check_row_content(&obj);
    match verdict {
        RowVerdict::Readable => ParsedRow::Ok(Value::Object(obj)),
        RowVerdict::Unreadable => ParsedRow::Unreadable,
        RowVerdict::Malformed => ParsedRow::Malformed,
    }
}

#[derive(Copy, Clone, PartialEq, Eq)]
enum RowVerdict {
    Readable,
    Unreadable,
    Malformed,
}

impl RowVerdict {
    fn combine(a: Self, b: Self) -> Self {
        if a == Self::Unreadable || b == Self::Unreadable {
            Self::Unreadable
        } else if a == Self::Malformed || b == Self::Malformed {
            Self::Malformed
        } else {
            Self::Readable
        }
    }
}

fn is_known_row_kind(kind: &str) -> bool {
    matches!(
        kind,
        "epoch" | "item" | "tombstone" | "submission" | "dispatch" | "lifecycle-batch" | "queue"
    )
}

fn is_known_envelope_key(k: &str) -> bool {
    matches!(
        k,
        "v" | "epoch"
            | "seq"
            | "fence"
            | "ts"
            | "recovered"
            | "turnScope"
            | "agentId"
            | "parentAgentId"
            | "providerParentRef"
            | "producerKind"
            | "attempt"
    )
}

fn row_declares_more(obj: &Map<String, Value>, kind: &str, source_annotations: bool) -> bool {
    if let Some(ts) = obj.get("turnScope") {
        let Some(tso) = ts.as_object() else {
            return true;
        };
        if tso
            .keys()
            .any(|k| !matches!(k.as_str(), "kind" | "turnItemId"))
        {
            return true;
        }
    }
    match kind {
        "epoch" => {
            if obj.keys().any(|k| {
                !is_known_envelope_key(k)
                    && !matches!(
                        k.as_str(),
                        "kind"
                            | "inputOrderLineage"
                            | "reason"
                            | "providerHandle"
                            | "historyOrigin"
                    )
            }) {
                return true;
            }
            if let Some(ph) = obj.get("providerHandle") {
                if provider_handle_declares_more(ph) {
                    return true;
                }
            }
            false
        }
        "item" => {
            if obj.keys().any(|k| {
                !is_known_envelope_key(k)
                    && !matches!(
                        k.as_str(),
                        "kind"
                            | "ownerFence"
                            | "executionOwner"
                            | "echoOf"
                            | "itemId"
                            | "revision"
                            | "body"
                    )
            }) {
                return true;
            }
            obj.get("body").is_some_and(item_body_declares_more)
        }
        "tombstone" => {
            if obj.keys().any(|k| {
                !is_known_envelope_key(k)
                    && !matches!(
                        k.as_str(),
                        "kind"
                            | "itemId"
                            | "revision"
                            | "stopEvent"
                            | "queueResume"
                            | "queueReopen"
                            | "queueReopenSince"
                            | "queueClear"
                            | "retireSubmission"
                    )
            }) {
                return true;
            }
            if let Some(se) = obj.get("stopEvent") {
                if let Some(seo) = se.as_object() {
                    if seo
                        .keys()
                        .any(|k| !matches!(k.as_str(), "reason" | "turnId" | "at" | "caller"))
                    {
                        return true;
                    }
                }
            }
            if let Some(qc) = obj.get("queueClear") {
                if let Some(qco) = qc.as_object() {
                    if qco
                        .keys()
                        .any(|k| !matches!(k.as_str(), "operationId" | "messageIds" | "lifted"))
                    {
                        return true;
                    }
                }
            }
            false
        }
        "submission" => {
            if obj.keys().any(|k| {
                !is_known_envelope_key(k)
                    && !matches!(
                        k.as_str(),
                        "kind"
                            | "inputOrderContext"
                            | "clientMessageId"
                            | "payloadFingerprint"
                            | "providerHandle"
                            | "body"
                            | "handoverRecorded"
                            | "queuedMessageId"
                            | "origin"
                            | "usageLimitContinuation"
                            | "source"
                            | "options"
                    )
            }) {
                return true;
            }
            if let Some(ph) = obj.get("providerHandle") {
                if provider_handle_declares_more(ph) {
                    return true;
                }
            }
            if let Some(ulc) = obj.get("usageLimitContinuation") {
                if let Some(uo) = ulc.as_object() {
                    if uo.keys().any(|k| {
                        !matches!(k.as_str(), "turnItemId" | "resetsAt" | "resetFromSwitch")
                    }) {
                        return true;
                    }
                }
            }
            if let Some(src) = obj.get("source") {
                if let Some(so) = src.as_object() {
                    if so.keys().any(|k| k != "kind") {
                        return true;
                    }
                }
            }
            obj.get("body").is_some_and(message_body_declares_more)
        }
        "dispatch" => {
            if obj.keys().any(|k| {
                !is_known_envelope_key(k)
                    && !matches!(
                        k.as_str(),
                        "kind"
                            | "clientMessageId"
                            | "state"
                            | "providerItemId"
                            | "reason"
                            | "carries"
                            | "rejection"
                            | "keptAsQueuedMessageId"
                            | "answeredInTurn"
                    )
            }) {
                return true;
            }
            if let Some(rej) = obj.get("rejection") {
                if failure_fact_declares_more(rej) {
                    return true;
                }
            }
            if let Some(ait) = obj.get("answeredInTurn") {
                if let Some(ao) = ait.as_object() {
                    if ao
                        .keys()
                        .any(|k| !matches!(k.as_str(), "turnItemId" | "via"))
                    {
                        return true;
                    }
                }
            }
            false
        }
        "lifecycle-batch" => {
            if obj.keys().any(|k| {
                !is_known_envelope_key(k)
                    && !matches!(k.as_str(), "kind" | "settlementId" | "mutations")
            }) {
                return true;
            }
            if let Some(Value::Array(muts)) = obj.get("mutations") {
                for m in muts {
                    let Some(mo) = m.as_object() else { continue };
                    let mk = mo.get("kind").and_then(Value::as_str);
                    match mk {
                        Some("item") => {
                            if mo.keys().any(|k| {
                                !matches!(
                                    k.as_str(),
                                    "kind"
                                        | "itemId"
                                        | "revision"
                                        | "body"
                                        | "turnScope"
                                        | "observedAt"
                                        | "ownerFence"
                                        | "executionOwner"
                                        | "echoOf"
                                        | "agentId"
                                        | "parentAgentId"
                                        | "providerParentRef"
                                        | "producerKind"
                                        | "attempt"
                                )
                            }) {
                                return true;
                            }
                            if let Some(ts) = mo.get("turnScope") {
                                if let Some(tso) = ts.as_object() {
                                    if tso
                                        .keys()
                                        .any(|k| !matches!(k.as_str(), "kind" | "turnItemId"))
                                    {
                                        return true;
                                    }
                                }
                            }
                            if mo.get("body").is_some_and(item_body_declares_more) {
                                return true;
                            }
                        }
                        Some("tombstone") => {
                            if mo
                                .keys()
                                .any(|k| !matches!(k.as_str(), "kind" | "itemId" | "revision"))
                            {
                                return true;
                            }
                        }
                        _ => {
                            if mo.get("kind").is_some_and(is_journal_tag) {
                                return true;
                            }
                        }
                    }
                }
            }
            false
        }
        "queue" => {
            if obj.keys().any(|k| {
                !is_known_envelope_key(k) && !matches!(k.as_str(), "kind" | "messageId" | "change")
            }) {
                return true;
            }
            let Some(chg) = obj.get("change").and_then(Value::as_object) else {
                return false;
            };
            match chg.get("op").and_then(Value::as_str) {
                Some("queued") => {
                    if chg.keys().any(|k| {
                        let base = matches!(
                            k.as_str(),
                            "op" | "body"
                                | "position"
                                | "queuedAt"
                                | "holdReason"
                                | "options"
                                | "targetSelection"
                                | "attempt"
                                | "deliveryMode"
                                | "unattended"
                                | "returned"
                        );
                        !base && !(source_annotations && k == "recovers")
                    }) {
                        return true;
                    }
                    if let Some(Value::Object(qa)) = chg.get("queuedAt") {
                        if qa
                            .keys()
                            .any(|k| !matches!(k.as_str(), "epoch" | "sequence"))
                        {
                            return true;
                        }
                    }
                    if let Some(Value::Object(ts)) = chg.get("targetSelection") {
                        if ts
                            .keys()
                            .any(|k| !matches!(k.as_str(), "agent" | "options" | "permissionMode"))
                        {
                            return true;
                        }
                    }
                    if let Some(Value::Object(ret)) = chg.get("returned") {
                        if ret
                            .keys()
                            .any(|k| !matches!(k.as_str(), "reason" | "rejection"))
                        {
                            return true;
                        }
                        if ret.get("rejection").is_some_and(failure_fact_declares_more) {
                            return true;
                        }
                    }
                    chg.get("body").is_some_and(message_body_declares_more)
                }
                Some("edited") => {
                    chg.keys().any(|k| !matches!(k.as_str(), "op" | "body"))
                        || chg.get("body").is_some_and(message_body_declares_more)
                }
                Some("moved") => chg.keys().any(|k| !matches!(k.as_str(), "op" | "position")),
                Some("held") => chg
                    .keys()
                    .any(|k| !matches!(k.as_str(), "op" | "holdReason")),
                Some("withdrawn") => chg.keys().any(|k| k != "op"),
                _ => chg.get("op").is_some_and(is_journal_tag),
            }
        }
        _ => false,
    }
}

fn provider_handle_declares_more(ph: &Value) -> bool {
    let Some(o) = ph.as_object() else {
        return false;
    };
    match o.get("kind").and_then(Value::as_str) {
        Some("codex") => o.keys().any(|k| !matches!(k.as_str(), "kind" | "threadId")),
        Some("claude") => o
            .keys()
            .any(|k| !matches!(k.as_str(), "kind" | "sessionId" | "leafUuid")),
        Some("opaque") => o
            .keys()
            .any(|k| !matches!(k.as_str(), "kind" | "agent" | "value")),
        _ => o.get("kind").is_some_and(is_journal_tag),
    }
}

fn failure_fact_declares_more(val: &Value) -> bool {
    let Some(o) = val.as_object() else {
        return false;
    };
    let Some(k) = o.get("kind") else {
        return false;
    };
    if let Some(ks) = k.as_str() {
        if !known_failure_kind(ks) && is_journal_tag(k) {
            return true;
        }
    }
    false
}

fn known_failure_kind(kind: &str) -> bool {
    matches!(
        kind,
        "providerStartFailed"
            | "savedConversationMissing"
            | "claudeBackgroundSessionOwned"
            | "startFailed"
            | "notSignedIn"
            | "cliMissing"
            | "cliUpgradeRequired"
            | "providerExited"
            | "restartFailed"
            | "providerRejected"
            | "providerUnavailable"
            | "providerSafetyStopped"
            | "providerResponseFailed"
            | "contextFull"
            | "pluginInputRequired"
            | "modelUnavailable"
            | "modelNotSelected"
            | "claudeEffortInvalid"
            | "attachmentInvalid"
            | "attachmentUnreadable"
            | "emptyMessage"
            | "commandUnavailable"
            | "queueFull"
            | "writeFailed"
            | "cancelled"
            | "chatClosed"
            | "hostRestarted"
            | "notDelivered"
            | "unconfirmed"
            | "commandRefused"
            | "compactionFailed"
            | "compactionUnconfirmed"
            | "cancelUnconfirmed"
            | "stopRefused"
            | "stopFailed"
            | "backgroundTaskNotStopped"
            | "answerUnconfirmed"
            | "hostFault"
            | "hostStopped"
            | "providerRetrying"
            | "usageLimitReached"
            | "previousExitUnverifiable"
            | "sessionNotRestored"
            | "sessionRestoredWithHistory"
            | "sessionBackendChanged"
    )
}

fn known_body_kind(kind: &str) -> bool {
    matches!(
        kind,
        "message"
            | "agent-start"
            | "agent-handoff"
            | "tool-call"
            | "diff"
            | "approval"
            | "question"
            | "status"
            | "turn"
            | "automation-saved"
            | "tool-added"
            | "wait-ended"
            | "automation-run-not-started"
            | "bot-item-note"
    )
}

fn known_block_type(t: &str) -> bool {
    matches!(
        t,
        "text"
            | "tool-call"
            | "tool-result"
            | "image-ref"
            | "subagent-group"
            | "subagent"
            | "background-task"
    )
}

fn item_body_declares_more(body: &Value) -> bool {
    let Some(o) = body.as_object() else {
        return false;
    };
    let Some(kind) = o.get("kind").and_then(Value::as_str) else {
        return false;
    };
    if !known_body_kind(kind) {
        return o.get("kind").is_some_and(is_journal_tag);
    }
    if kind == "message" {
        return message_body_declares_more(body);
    }
    false
}

fn message_body_declares_more(body: &Value) -> bool {
    let Some(o) = body.as_object() else {
        return false;
    };
    let Some(kind) = o.get("kind").and_then(Value::as_str) else {
        return false;
    };
    if kind != "message" {
        return o.get("kind").is_some_and(is_journal_tag);
    }
    if let Some(Value::Array(blocks)) = o.get("blocks") {
        for b in blocks {
            if let Some(bo) = b.as_object() {
                if let Some(t) = bo.get("type").and_then(Value::as_str) {
                    if !known_block_type(t) && bo.get("type").is_some_and(is_journal_tag) {
                        return true;
                    }
                }
            }
        }
    }
    false
}

fn drop_unusable_row_annotations(record: &mut Map<String, Value>) {
    if let Some(ctx) = record.get("inputOrderContext") {
        if !is_input_context(ctx) {
            record.remove("inputOrderContext");
        }
    }
    if let Some(lin) = record.get("inputOrderLineage") {
        if !is_input_lineage(lin) {
            record.remove("inputOrderLineage");
        }
    }
    drop_unusable_producer_linkage(record);
    drop_unusable_turn_scope(record);
    drop_unusable_owner_fence(record);
    if record.get("kind").and_then(Value::as_str) == Some("lifecycle-batch") {
        if let Some(Value::Array(ref mut muts)) = record.get_mut("mutations") {
            for m in muts {
                if let Some(mo) = m.as_object_mut() {
                    drop_unusable_producer_linkage(mo);
                    drop_unusable_turn_scope(mo);
                    drop_unusable_owner_fence(mo);
                    if let Some(oa) = mo.get("observedAt") {
                        if !oa.is_number() {
                            mo.remove("observedAt");
                        }
                    }
                }
            }
        }
    }
    drop_unusable_context_usage(record);
}

fn is_ordinal(v: Option<&Value>) -> bool {
    v.and_then(Value::as_i64).is_some_and(|n| n >= 0)
}

fn is_input_coordinate(v: &Value) -> bool {
    let Some(o) = v.as_object() else {
        return false;
    };
    o.get("epoch")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.is_empty())
        && is_ordinal(o.get("sequence"))
}

fn is_input_context(v: &Value) -> bool {
    let Some(o) = v.as_object() else {
        return false;
    };
    o.get("source").is_some_and(is_input_coordinate)
        && is_ordinal(o.get("cut"))
        && matches!(
            o.get("basis").and_then(Value::as_str),
            Some("observed") | Some("legacy")
        )
}

fn is_input_lineage(v: &Value) -> bool {
    let Some(o) = v.as_object() else {
        return false;
    };
    let Some(clock) = o.get("clock").and_then(Value::as_i64).filter(|&c| c >= 0) else {
        return false;
    };
    let Some(Value::Array(cards)) = o.get("cards") else {
        return false;
    };
    let mut seen = HashSet::new();
    for card in cards {
        let Some(co) = card.as_object() else {
            return false;
        };
        let Some(mid) = co
            .get("messageId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        else {
            return false;
        };
        if !seen.insert(mid) {
            return false;
        }
        let Some(intro) = co
            .get("introduced")
            .and_then(Value::as_i64)
            .filter(|&n| n >= 0 && n <= clock)
        else {
            return false;
        };
        let _ = intro;
        if let Some(base) = co.get("baseline") {
            let Some(bo) = base.as_object() else {
                return false;
            };
            let Some(coord) = bo.get("coordinate") else {
                return false;
            };
            if !coord.is_null() && !is_input_coordinate(coord) {
                return false;
            }
        }
    }
    true
}

fn drop_unusable_producer_linkage(record: &mut Map<String, Value>) {
    for field in [
        "agentId",
        "parentAgentId",
        "providerParentRef",
        "producerKind",
    ] {
        if let Some(v) = record.get(field) {
            if !v.as_str().is_some_and(|s| !s.is_empty()) {
                record.remove(field);
            }
        }
    }
    if let Some(att) = record.get("attempt") {
        if !att.is_i64() {
            record.remove("attempt");
        }
    }
}

fn drop_unusable_turn_scope(record: &mut Map<String, Value>) {
    if let Some(scope) = record.get("turnScope") {
        let ok = scope.as_object().is_some_and(|o| {
            matches!(
                o.get("kind").and_then(Value::as_str),
                Some("thread") | Some("unknown")
            ) || (o.get("kind").and_then(Value::as_str) == Some("turn")
                && o.get("turnItemId")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.is_empty()))
        });
        if !ok {
            record.remove("turnScope");
        }
    }
}

fn drop_unusable_owner_fence(record: &mut Map<String, Value>) {
    for k in ["ownerFence", "executionOwner"] {
        if let Some(v) = record.get(k) {
            if !v.as_i64().is_some_and(|n| n >= 0) {
                record.remove(k);
            }
        }
    }
}

fn drop_unusable_context_usage(record: &mut Map<String, Value>) {
    let check = |body: &mut Value| {
        if body.get("kind").and_then(Value::as_str) == Some("turn") {
            if let Some(cu) = body.get("contextUsage") {
                if !is_admissible_context_usage(cu) {
                    if let Some(bo) = body.as_object_mut() {
                        bo.remove("contextUsage");
                    }
                }
            }
        }
    };
    if record.get("kind").and_then(Value::as_str) == Some("item") {
        if let Some(body) = record.get_mut("body") {
            check(body);
        }
    } else if record.get("kind").and_then(Value::as_str) == Some("lifecycle-batch") {
        if let Some(Value::Array(ref mut muts)) = record.get_mut("mutations") {
            for m in muts {
                if let Some(body) = m.get_mut("body") {
                    check(body);
                }
            }
        }
    }
}

fn is_admissible_context_usage(v: &Value) -> bool {
    let Some(o) = v.as_object() else {
        return false;
    };
    o.get("usedTokens")
        .and_then(Value::as_f64)
        .is_some_and(|n| n >= 0.0)
        && o.get("contextWindow")
            .and_then(Value::as_f64)
            .is_some_and(|n| n > 0.0)
}

fn check_row_content(record: &Map<String, Value>) -> RowVerdict {
    let has_env = record
        .get("epoch")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.is_empty())
        && record
            .get("seq")
            .and_then(Value::as_i64)
            .is_some_and(|s| s >= 1)
        && record.get("fence").and_then(Value::as_i64).is_some()
        && record.get("ts").is_some_and(Value::is_number);
    if !has_env {
        return RowVerdict::Malformed;
    }
    let Some(kind) = record.get("kind") else {
        return RowVerdict::Malformed;
    };
    let Some(ks) = kind.as_str() else {
        return RowVerdict::Malformed;
    };
    match ks {
        "epoch" => {
            if record.get("reason").is_some_and(Value::is_string)
                && record.get("providerHandle").is_some_and(Value::is_object)
            {
                RowVerdict::Readable
            } else {
                RowVerdict::Malformed
            }
        }
        "item" => {
            let f = record.get("itemId").is_some_and(Value::is_string)
                && record.get("revision").is_some_and(Value::is_i64);
            if f && record.get("body").is_some_and(is_admissible_item_body) {
                RowVerdict::Readable
            } else {
                RowVerdict::Malformed
            }
        }
        "tombstone" => {
            if record.get("itemId").is_some_and(Value::is_string)
                && record.get("revision").is_some_and(Value::is_i64)
            {
                RowVerdict::Readable
            } else {
                RowVerdict::Malformed
            }
        }
        "submission" => {
            let f = record
                .get("clientMessageId")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.is_empty())
                && record
                    .get("payloadFingerprint")
                    .is_some_and(Value::is_string)
                && record.get("providerHandle").is_some_and(Value::is_object);
            let mv = record
                .get("body")
                .map(read_message_body_verdict)
                .unwrap_or(RowVerdict::Malformed);
            if f {
                mv
            } else {
                RowVerdict::combine(RowVerdict::Malformed, mv)
            }
        }
        "dispatch" => {
            let f = record
                .get("clientMessageId")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.is_empty())
                && record
                    .get("state")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.is_empty())
                && record
                    .get("providerItemId")
                    .is_some_and(|v| v.is_null() || v.is_string())
                && record
                    .get("reason")
                    .is_some_and(|v| v.is_null() || v.is_string());
            if f {
                RowVerdict::Readable
            } else {
                RowVerdict::Malformed
            }
        }
        "lifecycle-batch" => {
            let muts = record.get("mutations").and_then(Value::as_array);
            let valid_size = serde_json::to_string(&Value::Object(record.clone()))
                .is_ok_and(|s| s.len() < MAX_JOURNAL_LIFECYCLE_BATCH_BYTES);
            let f = record
                .get("settlementId")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.is_empty())
                && muts.is_some_and(|m| {
                    !m.is_empty() && m.len() <= MAX_JOURNAL_LIFECYCLE_BATCH_MUTATIONS
                })
                && valid_size;
            let mut res = if f {
                RowVerdict::Readable
            } else {
                RowVerdict::Malformed
            };
            if let Some(arr) = muts {
                for m in arr {
                    let mv = match m.as_object() {
                        None => RowVerdict::Malformed,
                        Some(mo) => match mo.get("kind").and_then(Value::as_str) {
                            Some("item") => {
                                if mo.get("itemId").is_some_and(Value::is_string)
                                    && mo.get("revision").is_some_and(Value::is_i64)
                                    && mo.get("body").is_some_and(is_admissible_item_body)
                                {
                                    RowVerdict::Readable
                                } else {
                                    RowVerdict::Malformed
                                }
                            }
                            Some("tombstone") => {
                                if mo.get("itemId").is_some_and(Value::is_string)
                                    && mo.get("revision").is_some_and(Value::is_i64)
                                {
                                    RowVerdict::Readable
                                } else {
                                    RowVerdict::Malformed
                                }
                            }
                            _ => {
                                if mo.get("kind").is_some_and(is_journal_tag) {
                                    RowVerdict::Unreadable
                                } else {
                                    RowVerdict::Malformed
                                }
                            }
                        },
                    };
                    res = RowVerdict::combine(res, mv);
                }
            }
            res
        }
        "queue" => check_queue_row_content(record),
        _ => {
            if is_journal_tag(kind) {
                RowVerdict::Unreadable
            } else {
                RowVerdict::Malformed
            }
        }
    }
}

fn check_queue_row_content(record: &Map<String, Value>) -> RowVerdict {
    if !record
        .get("messageId")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.is_empty())
    {
        return RowVerdict::Malformed;
    }
    let Some(chg) = record.get("change").and_then(Value::as_object) else {
        return RowVerdict::Malformed;
    };
    let Some(op_v) = chg.get("op") else {
        return RowVerdict::Malformed;
    };
    let pos_ok = chg.get("position").is_some_and(Value::is_number);
    let body_v = chg
        .get("body")
        .map(read_message_body_verdict)
        .unwrap_or(RowVerdict::Malformed);
    match op_v.as_str() {
        Some("queued") => {
            if pos_ok {
                body_v
            } else {
                RowVerdict::Malformed
            }
        }
        Some("edited") => body_v,
        Some("moved") => {
            if pos_ok {
                RowVerdict::Readable
            } else {
                RowVerdict::Malformed
            }
        }
        Some("held") => {
            if chg.get("holdReason").is_some_and(Value::is_string) {
                RowVerdict::Readable
            } else {
                RowVerdict::Malformed
            }
        }
        Some("withdrawn") => RowVerdict::Readable,
        _ => {
            if is_journal_tag(op_v) {
                RowVerdict::Unreadable
            } else {
                RowVerdict::Malformed
            }
        }
    }
}

fn is_admissible_item_body(body: &Value) -> bool {
    let Some(o) = body.as_object() else {
        return false;
    };
    o.get("kind").and_then(Value::as_str).is_some()
}

fn read_message_body_verdict(body: &Value) -> RowVerdict {
    let Some(o) = body.as_object() else {
        return RowVerdict::Malformed;
    };
    if o.get("kind").and_then(Value::as_str) == Some("message")
        && o.get("role").is_some_and(Value::is_string)
        && o.get("blocks").is_some_and(Value::is_array)
    {
        return RowVerdict::Readable;
    }
    if o.get("kind").is_some_and(is_journal_tag)
        && !o
            .get("kind")
            .and_then(Value::as_str)
            .is_some_and(known_body_kind)
    {
        RowVerdict::Unreadable
    } else {
        RowVerdict::Malformed
    }
}

// ============================================================================
// Reducer application (applyJournalRow / applyMarker5JournalRow)
// ============================================================================

fn apply_journal_row(state: &mut ReducerState, row: &Value, saved_at: i64) {
    let dispatch_applies = row["kind"].as_str() != Some("dispatch")
        || dispatch_applies_to_submission(
            row.get("clientMessageId")
                .and_then(Value::as_str)
                .and_then(|id| state.submissions.get(&id.to_owned())),
        );
    before_row(state, row);
    apply_row_facts(state, row, saved_at, false);
    fold_queue_row(state, row, false);
    fold_input_obligations(state, row, dispatch_applies);
    after_row(state, row);
}

fn apply_marker5_journal_row(state: &mut ReducerState, row: &Value, saved_at: i64) {
    before_row(state, row);
    apply_row_facts(state, row, saved_at, true);
    fold_queue_row(state, row, true);
    after_row(state, row);
}

fn before_row(state: &mut ReducerState, row: &Value) {
    if let Some(mut legacy) = state.legacy.take() {
        let seq = row["seq"].as_i64().unwrap_or(0);
        if row["kind"].as_str() == Some("dispatch") {
            if let Some(kept_qm) = row.get("keptAsQueuedMessageId").and_then(Value::as_str) {
                if let Some(cid) = row["clientMessageId"].as_str() {
                    if let (Some(own), Some(entry)) = (
                        state.input_entries.get(&cid.to_owned()),
                        state.submissions.get(&cid.to_owned()),
                    ) {
                        if !state.input_cards.contains_key(&kept_qm.to_owned()) {
                            let coord = json!({
                                "epoch": state.epoch,
                                "sequence": entry["acceptedSequence"].as_i64()
                                    .or_else(|| entry["submittedSequence"].as_i64())
                                    .unwrap_or(0)
                            });
                            let intro = own.context["cut"].as_i64().unwrap_or(0);
                            state.input_cards.insert(
                                kept_qm.to_owned(),
                                InputCard {
                                    introduced: intro,
                                    baseline_coord: Some(coord),
                                },
                            );
                        }
                    }
                }
            }
        }
        if row["kind"].as_str() == Some("epoch") {
            if let Some(lin) = row.get("inputOrderLineage").and_then(Value::as_object) {
                if let Some(clk) = lin.get("clock").and_then(Value::as_i64) {
                    legacy.base = clk;
                    legacy.clock = clk;
                    if let Some(Value::Array(cards)) = lin.get("cards") {
                        for c in cards {
                            if let (Some(mid), Some(intro)) = (
                                c.get("messageId").and_then(Value::as_str),
                                c.get("introduced").and_then(Value::as_i64),
                            ) {
                                let base_coord =
                                    c.get("baseline").and_then(|b| b.get("coordinate")).cloned();
                                state.input_cards.insert(
                                    mid.to_owned(),
                                    InputCard {
                                        introduced: intro,
                                        baseline_coord: base_coord,
                                    },
                                );
                            }
                        }
                    }
                }
            }
        }
        legacy.lineage_observe(seq);
        // recordJournalInputAdmission
        if row["kind"].as_str() == Some("submission")
            && row.get("handoverRecorded").and_then(Value::as_bool) == Some(true)
            && row.get("queuedMessageId").is_none()
        {
            if let Some(cid) = row["clientMessageId"].as_str() {
                let mut skip = false;
                if state.input_entries.contains_key(&cid.to_owned()) {
                    if state.submissions.contains_key(&cid.to_owned())
                        && !state.items.contains_key(&submission_key(cid))
                    {
                        state.input_entries.remove(&cid.to_owned());
                    } else {
                        skip = true;
                    }
                }
                if !skip {
                    legacy.ensure(state);
                    let cut = legacy.lineage_at(seq);
                    let coordinate = json!({ "epoch": row["epoch"], "sequence": seq });
                    let context = if let Some(ctx) =
                        row.get("inputOrderContext").and_then(Value::as_object)
                    {
                        let mut c = ctx.clone();
                        c.insert("basis".to_owned(), json!("observed"));
                        Value::Object(c)
                    } else {
                        json!({ "source": coordinate, "basis": "observed", "cut": cut })
                    };
                    let witness = legacy.query_selected_command_card(state, cut);
                    state.input_entries.insert(
                        cid.to_owned(),
                        InputEntry {
                            context,
                            witness_card_id: witness,
                        },
                    );
                }
            }
        }
        state.legacy = Some(legacy);
    }
}

fn after_row(state: &mut ReducerState, row: &Value) {
    let mut nt = std::mem::take(&mut state.newest_turn);
    nt.after_row(state, row);
    state.newest_turn = nt;

    let mut legacy_refresh_ids: Vec<String> = Vec::new();
    match row["kind"].as_str() {
        Some("submission") | Some("dispatch") => {
            if let Some(cid) = row["clientMessageId"].as_str() {
                legacy_refresh_ids.push(cid.to_owned());
            }
        }
        Some("item") => {
            if let Some(raw) = row["itemId"].as_str() {
                let resolved = state.aliases.get(raw).map(String::as_str).unwrap_or(raw);
                if let Some(ParsedItemKey::Orca {
                    client_message_id: cid,
                }) = parse_item_key(resolved)
                {
                    legacy_refresh_ids.push(cid);
                }
            }
        }
        Some("tombstone") => {
            if let Some(raw) = row["itemId"].as_str() {
                let resolved = state.aliases.get(raw).map(String::as_str).unwrap_or(raw);
                if row.get("retireSubmission").and_then(Value::as_bool) == Some(true) {
                    if let Some(ParsedItemKey::Orca {
                        client_message_id: cid,
                    }) = parse_item_key(resolved)
                    {
                        legacy_refresh_ids.push(cid);
                    }
                }
            }
        }
        Some("lifecycle-batch") => {
            if let Some(muts) = row.get("mutations").and_then(Value::as_array) {
                for m in muts {
                    if let Some(raw) = m["itemId"].as_str() {
                        let resolved = state.aliases.get(raw).map(String::as_str).unwrap_or(raw);
                        if let Some(ParsedItemKey::Orca {
                            client_message_id: cid,
                        }) = parse_item_key(resolved)
                        {
                            legacy_refresh_ids.push(cid);
                        }
                    }
                }
            }
        }
        Some("queue") => {
            if let Some(mid) = row["messageId"].as_str() {
                if let Some(cid) = state
                    .queue_cards
                    .get(&mid.to_owned())
                    .and_then(|c| c.get("consumedAs").and_then(Value::as_str))
                {
                    legacy_refresh_ids.push(cid.to_owned());
                }
            }
        }
        _ => {}
    }
    if let Some(mut legacy) = state.legacy.take() {
        for cid in &legacy_refresh_ids {
            if let Some(entry) = state.submissions.get(cid).cloned() {
                if entry["dispatchState"].as_str() != Some("pending") {
                    state.input_entries.remove(cid);
                }
                if let Some(qm) = entry.get("queuedMessageId").and_then(Value::as_str) {
                    if let Some(card) = state.queue_cards.get(&qm.to_owned()).cloned() {
                        if card["consumedAs"].as_str() == Some(cid.as_str()) {
                            legacy.index_card(state, &card);
                            if !legacy.reconstructing
                                && !current_input_identity(
                                    state,
                                    qm,
                                    legacy.overlays.contains_key(qm),
                                )
                            {
                                legacy.release_card(qm);
                                state.input_cards.remove(&qm.to_owned());
                            }
                        }
                    }
                }
            }
        }
        state.legacy = Some(legacy);
    }

    match row["kind"].as_str() {
        Some("submission") | Some("dispatch") => {
            if let Some(cid) = row["clientMessageId"].as_str() {
                state.refresh_after(cid);
            }
        }
        Some("tombstone") => {
            if row.get("retireSubmission").and_then(Value::as_bool) == Some(true) {
                if let Some(raw) = row["itemId"].as_str() {
                    if let Some(ParsedItemKey::Orca {
                        client_message_id: cid,
                    }) = parse_item_key(raw)
                    {
                        state.refresh_after(&cid);
                    }
                }
            }
        }
        Some("item") => {
            if let Some(raw) = row["itemId"].as_str() {
                let resolved = state.aliases.get(raw).map(String::as_str).unwrap_or(raw);
                if let Some(ParsedItemKey::Orca {
                    client_message_id: cid,
                }) = parse_item_key(resolved)
                {
                    if state.submissions.contains_key(&cid) {
                        state.refresh_after(&cid);
                    }
                }
            }
        }
        Some("lifecycle-batch") => {
            if let Some(muts) = row.get("mutations").and_then(Value::as_array) {
                for m in muts {
                    if let Some(raw) = m["itemId"].as_str() {
                        let resolved = state.aliases.get(raw).map(String::as_str).unwrap_or(raw);
                        if let Some(ParsedItemKey::Orca {
                            client_message_id: cid,
                        }) = parse_item_key(resolved)
                        {
                            if state.submissions.contains_key(&cid) {
                                state.refresh_after(&cid);
                            }
                        }
                    }
                }
            }
        }
        Some("queue") => {
            if let Some(mid) = row["messageId"].as_str() {
                if let Some(cid) = state
                    .queue_cards
                    .get(&mid.to_owned())
                    .and_then(|c| c.get("consumedAs").and_then(Value::as_str))
                    .map(str::to_owned)
                {
                    state.refresh_after(&cid);
                }
            }
        }
        _ => {}
    }
}

fn apply_row_facts(state: &mut ReducerState, row: &Value, saved_at: i64, marker5: bool) {
    let seq = row["seq"].as_i64().unwrap_or(0);
    let fence = row["fence"].as_i64().unwrap_or(0);
    let ts = row["ts"].as_i64().unwrap_or(0);
    state.last_sequence = state.last_sequence.max(seq);
    state.highest_fence = state.highest_fence.max(fence);

    let kind = row["kind"].as_str().unwrap_or("");
    if kind == "epoch" {
        if !marker5 {
            state.context_boundary = seq;
            state.derived_turn_scope = None;
        }
        let raw = if row.get("reason").and_then(Value::as_str) == Some("legacy_import") {
            Some(json!({
                "version": 1,
                "kind": "legacy_import",
                "providerHandle": row["providerHandle"],
                "importedAt": row["ts"],
            }))
        } else {
            row.get("historyOrigin").cloned()
        };
        state.history_origin = raw.map(|r| {
            json!({
                "providerHandle": row["providerHandle"],
                "raw": r,
            })
        });
        return;
    }
    if kind == "queue" {
        return;
    }
    let is_pr_event = kind == "item"
        && row["body"].get("kind").and_then(Value::as_str) == Some("status")
        && row["body"].get("presentation").and_then(Value::as_str) == Some("pull-request-event");
    if !is_pr_event {
        state.last_activity_at = state.last_activity_at.max(ts);
    }

    match kind {
        "item" => {
            let raw_id = row["itemId"].as_str().unwrap_or("");
            let rev = row["revision"].as_i64().unwrap_or(0);
            if item_revision_is_stale(state, raw_id, rev) {
                return;
            }
            if !state.item_echoes.contains_key(&raw_id.to_owned()) {
                if let Some(echo_of) = row.as_object().and_then(|o| o.get("echoOf")) {
                    state.item_echoes.insert(raw_id.to_owned(), echo_of.clone());
                }
            }
            let item_id = resolve_item_id(state, raw_id, &row["body"], marker5);
            if !state.item_echoes.contains_key(&raw_id.to_owned()) {
                accept_submission_from_provider_item(state, raw_id, &item_id, row);
            }
            let scope = row
                .get("turnScope")
                .cloned()
                .unwrap_or_else(|| state.derived_scope_for(&row["body"]));
            let item = build_render_item(&item_id, rev, &row["body"], row, scope, row, 0);
            upsert_item(
                state,
                &item_id,
                rev,
                item,
                fence,
                row.get("ownerFence").and_then(Value::as_i64),
                row.get("executionOwner").and_then(Value::as_i64),
            );
            let ef = state
                .item_execution_owners
                .get(&item_id)
                .or_else(|| state.item_fences.get(&item_id))
                .copied()
                .unwrap_or(fence);
            observe_provider_activity(state, row, raw_id, &row["body"], saved_at, ef);
        }
        "tombstone" => {
            if row.get("stopEvent").is_some()
                || row.get("queueResume").and_then(Value::as_bool) == Some(true)
                || row.get("queueReopen").and_then(Value::as_bool) == Some(true)
                || row.get("queueClear").is_some()
            {
                fold_queue_pause_mark(&mut state.queue_pause_marks, row);
                return;
            }
            let raw_id = row["itemId"].as_str().unwrap_or("");
            let rev = row["revision"].as_i64().unwrap_or(0);
            let resolved = state
                .aliases
                .get(&raw_id.to_owned())
                .cloned()
                .unwrap_or_else(|| raw_id.to_owned());
            remove_item(state, &resolved, rev);
            if row.get("retireSubmission").and_then(Value::as_bool) == Some(true) {
                retire_rewound_submission(state, raw_id);
                if marker5 {
                    if let Some(ParsedItemKey::Orca {
                        client_message_id: cid,
                    }) = parse_item_key(raw_id)
                    {
                        state.submissions.remove(&cid);
                        state.receipts.remove(&cid);
                    }
                }
            }
        }
        "lifecycle-batch" => {
            let sid = row["settlementId"].as_str().unwrap_or("");
            if state.applied_settlement_ids.contains(&sid.to_owned()) {
                return;
            }
            if let Some(Value::Array(muts)) = row.get("mutations") {
                for (seq_idx, m) in muts.iter().enumerate() {
                    match m["kind"].as_str() {
                        Some("item") => {
                            let raw_id = m["itemId"].as_str().unwrap_or("");
                            let rev = m["revision"].as_i64().unwrap_or(0);
                            if item_revision_is_stale(state, raw_id, rev) {
                                continue;
                            }
                            if !state.item_echoes.contains_key(&raw_id.to_owned()) {
                                if let Some(echo_of) = m.as_object().and_then(|o| o.get("echoOf")) {
                                    state.item_echoes.insert(raw_id.to_owned(), echo_of.clone());
                                }
                            }
                            let item_id = resolve_item_id(state, raw_id, &m["body"], marker5);
                            if !state.item_echoes.contains_key(&raw_id.to_owned()) {
                                accept_submission_from_provider_item(state, raw_id, &item_id, row);
                            }
                            let producer = if names_producer(m) { m } else { row };
                            let scope = m
                                .get("turnScope")
                                .cloned()
                                .unwrap_or_else(|| state.derived_scope_for(&m["body"]));
                            let mut item = build_render_item(
                                &item_id, rev, &m["body"], row, scope, producer, seq_idx,
                            );
                            if let Some(oa) = m.get("observedAt") {
                                item["observedAt"] = oa.clone();
                            }
                            upsert_item(
                                state,
                                &item_id,
                                rev,
                                item,
                                fence,
                                m.get("ownerFence").and_then(Value::as_i64),
                                None,
                            );
                            let ef = state
                                .item_execution_owners
                                .get(&item_id)
                                .or_else(|| state.item_fences.get(&item_id))
                                .copied()
                                .unwrap_or(fence);
                            observe_provider_activity(state, row, raw_id, &m["body"], saved_at, ef);
                        }
                        Some("tombstone") => {
                            let raw_id = m["itemId"].as_str().unwrap_or("");
                            let rev = m["revision"].as_i64().unwrap_or(0);
                            let resolved = state
                                .aliases
                                .get(&raw_id.to_owned())
                                .cloned()
                                .unwrap_or_else(|| raw_id.to_owned());
                            remove_item(state, &resolved, rev);
                        }
                        _ => {}
                    }
                }
            }
            state.applied_settlement_ids.insert(sid.to_owned());
            while state.applied_settlement_ids.len() > MAX_JOURNAL_APPLIED_SETTLEMENT_IDS {
                if let Some(oldest) = state.applied_settlement_ids.oldest().cloned() {
                    state.applied_settlement_ids.remove(&oldest);
                } else {
                    break;
                }
            }
        }
        "submission" => {
            apply_submission_row(state, row);
        }
        "dispatch" => {
            apply_dispatch_row(state, row);
        }
        _ => {}
    }
}

fn names_producer(v: &Value) -> bool {
    v.get("agentId").is_some_and(Value::is_string)
        || v.get("parentAgentId").is_some_and(Value::is_string)
        || v.get("providerParentRef").is_some_and(Value::is_string)
        || v.get("producerKind").is_some_and(Value::is_string)
}

fn copy_linkage_fields(src: &Value, dst: &mut Map<String, Value>) {
    for k in [
        "agentId",
        "parentAgentId",
        "providerParentRef",
        "producerKind",
        "attempt",
    ] {
        if let Some(v) = src.get(k) {
            if !v.is_null() {
                dst.insert(k.to_owned(), v.clone());
            }
        }
    }
}

fn build_render_item(
    item_id: &str,
    rev: i64,
    body: &Value,
    row: &Value,
    turn_scope: Value,
    producer: &Value,
    sequence_index: usize,
) -> Value {
    let mut obj = Map::new();
    obj.insert("itemId".to_owned(), json!(item_id));
    obj.insert("revision".to_owned(), json!(rev));
    obj.insert("body".to_owned(), body.clone());
    obj.insert("sequence".to_owned(), row["seq"].clone());
    if sequence_index > 0 {
        obj.insert("sequenceIndex".to_owned(), json!(sequence_index));
    }
    obj.insert("observedAt".to_owned(), row["ts"].clone());
    if row.get("recovered").and_then(Value::as_bool) == Some(true) {
        obj.insert("recoveredAt".to_owned(), row["ts"].clone());
        obj.insert("recovered".to_owned(), json!(true));
    }
    obj.insert("turnScope".to_owned(), turn_scope);
    copy_linkage_fields(producer, &mut obj);
    Value::Object(obj)
}

fn item_revision_is_stale(state: &ReducerState, raw_id: &str, rev: i64) -> bool {
    let resolved = state
        .aliases
        .get(&raw_id.to_owned())
        .map(String::as_str)
        .unwrap_or(raw_id);
    if state
        .tombstones
        .get(&resolved.to_owned())
        .is_some_and(|&t| rev <= t)
    {
        return true;
    }
    state
        .items
        .get(&resolved.to_owned())
        .and_then(|i| i["revision"].as_i64())
        .is_some_and(|r| rev <= r)
}

fn resolve_item_id(state: &mut ReducerState, item_id: &str, body: &Value, marker5: bool) -> String {
    if let Some(aliased) = state.aliases.get(&item_id.to_owned()) {
        return aliased.clone();
    }
    let claimant = echo_claimant(state, item_id, body, marker5);
    let Some(sub_key) = claimant else {
        return item_id.to_owned();
    };
    state.aliases.insert(item_id.to_owned(), sub_key.clone());
    sub_key
}

fn is_write_failure_submission(sub: &Value) -> bool {
    if read_failure_fact(&sub["rejection"]).and_then(|f| {
        f.get("kind")
            .and_then(Value::as_str)
            .map(|k| k == "writeFailed")
    }) == Some(true)
    {
        return true;
    }
    sub.get("reason")
        .and_then(Value::as_str)
        .is_some_and(|r| r == "provider_write_failed" || r.starts_with("provider_write_failed: "))
}

fn echo_claimant(
    state: &mut ReducerState,
    item_id: &str,
    body: &Value,
    marker5: bool,
) -> Option<String> {
    if state.item_echoes.contains_key(&item_id.to_owned()) {
        return None;
    }
    if body.get("kind").and_then(Value::as_str) != Some("message")
        || body.get("role").and_then(Value::as_str) != Some("user")
    {
        return None;
    }
    match parse_item_key(item_id) {
        Some(ParsedItemKey::Orca { .. }) | None => return None,
        Some(
            ParsedItemKey::Codex { .. }
            | ParsedItemKey::Claude { .. }
            | ParsedItemKey::Legacy { .. },
        ) => {}
    }
    let fp = send_body_fingerprint(&state.session_id, body);
    let context_seq = state
        .items
        .values()
        .filter(|it| is_context_clear(&it["body"]))
        .filter_map(|it| it["sequence"].as_i64())
        .max()
        .unwrap_or(0);

    let claims = |cand: &Value, st: &ReducerState| -> bool {
        let cid = cand["clientMessageId"].as_str().unwrap_or("");
        let sub_key = submission_key(cid);
        let acc_ok =
            context_seq == 0 || cand["acceptedSequence"].as_i64().unwrap_or(0) > context_seq;
        let not_rej = cand["dispatchState"].as_str() != Some("rejected")
            && !is_write_failure_submission(cand);
        let fp_ok = cand["payloadFingerprint"].as_str() == Some(fp.as_str());
        let item_ok = if marker5 {
            st.items.get(&sub_key).and_then(|i| i["revision"].as_i64()) == Some(0)
        } else {
            !st.input_echoes.contains(&sub_key) && st.items.contains_key(&sub_key)
        };
        acc_ok && not_rej && fp_ok && item_ok
    };

    if state.legacy.is_none() {
        // Fallback scan matching memoryJournalEchoClaimant !owner branch
        let mut cands: Vec<&Value> = state.submissions.values().collect();
        cands.sort_by_key(|c| c["submittedAt"].as_i64().unwrap_or(0));
        for c in cands {
            if claims(c, state) {
                return Some(submission_key(c["clientMessageId"].as_str()?));
            }
        }
        return None;
    }

    let mut ordered_ids: Vec<(i64, usize, String)> = state
        .echo_fingerprints
        .iter()
        .filter(|(id, cfp)| {
            cfp.as_str() == fp
                && (marker5
                    || !state
                        .retired_echo_claims
                        .contains(&(fp.clone(), (*id).clone())))
        })
        .filter_map(|(id, _)| {
            let entry = state.submissions.get(id)?;
            let ord = state.input_ordinal(id)?;
            Some((entry["submittedAt"].as_i64().unwrap_or(0), ord, id.clone()))
        })
        .collect();
    ordered_ids.sort();

    let mut matched_id: Option<String> = None;
    let mut echoed: Vec<String> = Vec::new();
    for (_, _, id) in ordered_ids {
        let sub_key = submission_key(&id);
        if !marker5 && state.input_echoes.contains(&sub_key) {
            echoed.push(id);
        } else if let Some(cand) = state.submissions.get(&id) {
            if claims(cand, state) {
                matched_id = Some(id);
                break;
            }
        }
    }
    for eid in echoed {
        state.retired_echo_claims.insert((fp.clone(), eid));
    }
    matched_id.map(|id| submission_key(&id))
}

fn upsert_item(
    state: &mut ReducerState,
    item_id: &str,
    rev: i64,
    next: Value,
    fence: i64,
    owner_fence: Option<i64>,
    execution_owner: Option<i64>,
) {
    if state
        .tombstones
        .get(&item_id.to_owned())
        .is_some_and(|&t| rev <= t)
    {
        return;
    }
    let existing = state.items.get(&item_id.to_owned()).cloned();
    if existing
        .as_ref()
        .and_then(|e| e["revision"].as_i64())
        .is_some_and(|r| rev <= r)
    {
        return;
    }
    let root = is_root_item(&next);
    state.observe_derived_turn_scope(
        item_id,
        root,
        existing.as_ref().map(|e| &e["body"]),
        next.get("body"),
    );
    if let Some(eo) = execution_owner {
        state.item_execution_owners.insert(item_id.to_owned(), eo);
    }
    match existing {
        None => {
            state.items.insert(item_id.to_owned(), next);
            state
                .item_fences
                .insert(item_id.to_owned(), owner_fence.unwrap_or(fence));
            state.tombstones.remove(&item_id.to_owned());
        }
        Some(ex) => {
            let updated = item_revision_value(&ex, next);
            state.items.insert(item_id.to_owned(), updated);
            state.tombstones.remove(&item_id.to_owned());
        }
    }
    state.refresh_echo_claim(item_id);
    if let Some(ParsedItemKey::Orca {
        client_message_id: cid,
    }) = parse_item_key(item_id)
    {
        if state.items.contains_key(&submission_key(&cid)) {
            state.refresh_echo_claim(&cid);
        }
    }
}

fn item_revision_value(existing: &Value, next: Value) -> Value {
    let submitted = existing["body"].get("kind").and_then(Value::as_str) == Some("message")
        && existing["body"].get("role").and_then(Value::as_str) == Some("user")
        && matches!(
            parse_item_key(existing["itemId"].as_str().unwrap_or("")),
            Some(ParsedItemKey::Orca { .. })
        );
    let mut obj = next.as_object().cloned().unwrap_or_default();
    obj.remove("sequenceIndex");
    if !names_producer(&next) {
        copy_linkage_fields(existing, &mut obj);
    }
    if submitted {
        obj.insert("body".to_owned(), existing["body"].clone());
    }
    obj.insert("sequence".to_owned(), existing["sequence"].clone());
    if let Some(si) = existing.get("sequenceIndex") {
        obj.insert("sequenceIndex".to_owned(), si.clone());
    }
    obj.insert("observedAt".to_owned(), existing["observedAt"].clone());
    let ts = existing
        .get("turnScope")
        .or_else(|| obj.get("turnScope"))
        .cloned();
    if let Some(scope) = ts {
        obj.insert("turnScope".to_owned(), scope);
    }
    Value::Object(obj)
}

fn remove_item(state: &mut ReducerState, item_id: &str, rev: i64) {
    if state
        .items
        .get(&item_id.to_owned())
        .and_then(|e| e["revision"].as_i64())
        .is_some_and(|r| rev <= r)
    {
        return;
    }
    if state
        .tombstones
        .get(&item_id.to_owned())
        .is_some_and(|&t| rev <= t)
    {
        return;
    }
    if let Some(existing) = state.items.get(&item_id.to_owned()).cloned() {
        let root = is_root_item(&existing);
        state.observe_derived_turn_scope(item_id, root, Some(&existing["body"]), None);
        if let Some(tid) =
            read_turn(&existing["body"]).and_then(|t| t.get("turnId").and_then(Value::as_str))
        {
            state.removed_turn_ids.insert(tid.to_owned());
        }
    }
    state.tombstones.insert(item_id.to_owned(), rev);
    state.items.remove(&item_id.to_owned());
    state.item_fences.remove(&item_id.to_owned());
    state.item_execution_owners.remove(&item_id.to_owned());
    if let Some(ParsedItemKey::Orca {
        client_message_id: cid,
    }) = parse_item_key(item_id)
    {
        state.refresh_echo_claim(&cid);
    }
}

fn retire_rewound_submission(state: &mut ReducerState, item_id: &str) {
    if !matches!(parse_item_key(item_id), Some(ParsedItemKey::Orca { .. })) {
        return;
    }
    let to_remove: Vec<String> = state
        .aliases
        .iter()
        .filter_map(|(k, v)| if v == item_id { Some(k.clone()) } else { None })
        .collect();
    for k in to_remove {
        state.aliases.remove(&k);
    }
}

fn accept_submission_from_provider_item(
    state: &mut ReducerState,
    provider_item_id: &str,
    resolved_item_id: &str,
    row: &Value,
) {
    if provider_item_id == resolved_item_id {
        return;
    }
    state.input_echoes.insert(resolved_item_id.to_owned());
    let Some(ParsedItemKey::Orca {
        client_message_id: cid,
    }) = parse_item_key(resolved_item_id)
    else {
        return;
    };
    let Some(mut sub) = state.submissions.get(&cid).cloned() else {
        return;
    };
    if !dispatch_applies_to_submission(Some(&sub)) {
        return;
    }
    sub["fence"] = row["fence"].clone();
    sub["dispatchState"] = json!("accepted");
    state.input_candidates.remove(&cid);
    note_turn_accepted(state, &sub);
    sub["providerItemId"] = json!(provider_item_id);
    sub["reason"] = Value::Null;
    sub["resolvedAt"] = row["ts"].clone();
    if let Some(o) = sub.as_object_mut() {
        o.remove("recovered");
    }
    state.submissions.insert(cid.clone(), sub);
    state.receipts.insert(
        cid.clone(),
        json!({
            "clientMessageId": cid,
            "providerItemId": provider_item_id,
            "cursor": { "epoch": row["epoch"], "sequence": row["seq"] },
            "acceptedAt": row["ts"],
        }),
    );
}

fn observe_provider_activity(
    state: &mut ReducerState,
    row: &Value,
    raw_item_id: &str,
    body: &Value,
    saved_at: i64,
    fence: i64,
) {
    if row.get("recovered").and_then(Value::as_bool) == Some(true) {
        return;
    }
    let active_body = match body.get("kind").and_then(Value::as_str) {
        Some("message") => body.get("role").and_then(Value::as_str) != Some("user"),
        Some("tool-call") => body.get("endedAs").is_none(),
        Some("approval") | Some("question") => {
            body["resolution"].get("state").and_then(Value::as_str) == Some("pending")
        }
        _ => match read_turn(body) {
            Some(t) => t["state"].as_str() == Some("running"),
            None => true,
        },
    };
    if !active_body {
        return;
    }
    let ok_id = match parse_item_key(raw_item_id) {
        None => false,
        Some(
            ParsedItemKey::Codex { .. }
            | ParsedItemKey::Claude { .. }
            | ParsedItemKey::Legacy { .. },
        ) => true,
        Some(ParsedItemKey::Orca {
            client_message_id: cid,
        }) => {
            cid.starts_with("codex-item:")
                || (body.get("kind").and_then(Value::as_str) == Some("status")
                    && body.get("providerFrame").is_some())
        }
    };
    if !ok_id {
        return;
    }
    let prev = state.provider_activity_at.get(&fence).copied().unwrap_or(0);
    state.provider_activity_at.insert(fence, prev.max(saved_at));
}

fn fold_queue_pause_mark(marks: &mut QueuePauseMarks, row: &Value) {
    let seq = row["seq"].as_i64().unwrap_or(0);
    if let Some(se) = row.get("stopEvent").and_then(Value::as_object) {
        if se.get("reason").is_some_and(Value::is_string)
            && se.get("at").and_then(Value::as_f64).is_some()
        {
            marks.latest_stop =
                Some(json!({ "sequence": seq, "event": Value::Object(se.clone()) }));
            if marks.manual_stop.is_some()
                && se.get("reason").and_then(Value::as_str) == Some("user-stop")
            {
                let mut ev = se.clone();
                ev.insert("reason".to_owned(), json!("user-stop"));
                marks.manual_stop =
                    Some(Some(json!({ "sequence": seq, "event": Value::Object(ev) })));
            }
        }
    } else if row.get("queueResume").and_then(Value::as_bool) == Some(true) {
        marks.resumed_sequence = seq;
    } else if row.get("queueReopen").and_then(Value::as_bool) == Some(true) {
        let since = row.get("queueReopenSince").and_then(Value::as_i64);
        let start = since.filter(|&s| s > 0 && s <= seq).unwrap_or(seq);
        marks.reopened_sequence = marks.reopened_sequence.max(start);
    } else if let Some(qc) = row.get("queueClear").and_then(Value::as_object) {
        if let (Some(op_id), Some(Value::Array(mids))) = (
            qc.get("operationId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty()),
            qc.get("messageIds"),
        ) {
            let valid_ids: Option<Vec<String>> = mids
                .iter()
                .map(|m| m.as_str().filter(|s| !s.is_empty()).map(str::to_owned))
                .collect();
            let lifted = qc.get("lifted");
            if let Some(message_ids) = valid_ids {
                if lifted.is_none() || lifted.and_then(Value::as_bool) == Some(true) {
                    marks.cleared = Some(QueueClearMark {
                        sequence: seq,
                        operation_id: op_id.to_owned(),
                        message_ids,
                        lifted: lifted.and_then(Value::as_bool) == Some(true),
                    });
                }
            }
        }
    }
}

pub fn read_execution_options(val: Option<&Value>) -> Option<Value> {
    let o = val?.as_object()?;
    let mut out = Map::new();
    if let Some(m) = o.get("model").and_then(Value::as_str) {
        if !m.is_empty() && m.chars().count() <= 256 {
            out.insert("model".to_owned(), json!(m));
        } else {
            return None;
        }
    }
    if let Some(e) = o.get("effort").and_then(Value::as_str) {
        if !e.is_empty() && e.chars().count() <= 64 {
            out.insert("effort".to_owned(), json!(e));
        } else {
            return None;
        }
    }
    if let Some(p) = o.get("personality").and_then(Value::as_str) {
        if !p.is_empty() && p.chars().count() <= 64 {
            out.insert("personality".to_owned(), json!(p));
        } else {
            return None;
        }
    }
    if let Some(fm) = o.get("fastMode").and_then(Value::as_str) {
        if matches!(fm, "true" | "false") {
            out.insert("fastMode".to_owned(), json!(fm));
        } else {
            return None;
        }
    }
    if let Some(st) = o.get("serviceTier").and_then(Value::as_str) {
        if !st.is_empty() && st.chars().count() <= 64 {
            out.insert("serviceTier".to_owned(), json!(st));
        } else {
            return None;
        }
    }
    if let Some(im) = o.get("interactionMode").and_then(Value::as_str) {
        if matches!(im, "default" | "plan") {
            out.insert("interactionMode".to_owned(), json!(im));
        } else {
            return None;
        }
    }
    Some(Value::Object(out))
}

pub fn submission_from_row(row: &Value) -> Value {
    let mut obj = Map::new();
    obj.insert("clientMessageId".to_owned(), row["clientMessageId"].clone());
    obj.insert("fence".to_owned(), row["fence"].clone());
    obj.insert(
        "payloadFingerprint".to_owned(),
        row["payloadFingerprint"].clone(),
    );
    obj.insert("dispatchState".to_owned(), json!("pending"));
    obj.insert("providerItemId".to_owned(), Value::Null);
    obj.insert("reason".to_owned(), Value::Null);
    obj.insert("submittedAt".to_owned(), row["ts"].clone());
    obj.insert("resolvedAt".to_owned(), Value::Null);
    obj.insert("submittedSequence".to_owned(), row["seq"].clone());
    if row.get("handoverRecorded").and_then(Value::as_bool) == Some(true) {
        obj.insert("handoverRecorded".to_owned(), json!(true));
        obj.insert("acceptedSequence".to_owned(), row["seq"].clone());
    }
    if let Some(qm) = row
        .get("queuedMessageId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        obj.insert("queuedMessageId".to_owned(), json!(qm));
    }
    if let Some(or) = row.get("origin").and_then(Value::as_str) {
        if matches!(or, "client" | "host") {
            obj.insert("origin".to_owned(), json!(or));
        }
    }
    if let Some(ulc) = row.get("usageLimitContinuation").filter(|v| v.is_object()) {
        obj.insert("usageLimitContinuation".to_owned(), ulc.clone());
    }
    if let Some(src) = row.get("source") {
        let sk = src
            .as_object()
            .and_then(|o| o.get("kind").and_then(Value::as_str))
            .unwrap_or("");
        obj.insert("source".to_owned(), json!({ "kind": sk }));
    }
    if let Some(opts) = read_execution_options(row.get("options")) {
        obj.insert("options".to_owned(), opts);
    }
    Value::Object(obj)
}

fn apply_submission_row(state: &mut ReducerState, row: &Value) {
    let cid = row["clientMessageId"].as_str().unwrap_or("").to_owned();
    let sub = submission_from_row(row);
    state.submissions.insert(cid.clone(), sub);
    let item_id = submission_key(&cid);
    let scope = if row.get("handoverRecorded").and_then(Value::as_bool) == Some(true) {
        json!({ "kind": "thread" })
    } else {
        row.get("turnScope")
            .cloned()
            .unwrap_or_else(|| state.derived_scope_for(&row["body"]))
    };
    let item = build_render_item(&item_id, 0, &row["body"], row, scope, row, 0);
    let fence = row["fence"].as_i64().unwrap_or(0);
    upsert_item(state, &item_id, 0, item, fence, None, None);
}

fn bound_inline_reason(text: &str) -> String {
    if text.len() <= JOURNAL_DISPATCH_REASON_LIMIT_BYTES {
        return text.to_owned();
    }
    let head = utf8_head(text, JOURNAL_DISPATCH_REASON_LIMIT_BYTES);
    let digest = sha256_hex(text.as_bytes());
    let short_digest = &digest[..12.min(digest.len())];
    format!(
        "{head}\n[Orca: output truncated — {} bytes total, digest {short_digest}]",
        text.len()
    )
}

pub fn read_answered_turn(val: &Value) -> Value {
    let Some(o) = val.as_object() else {
        return Value::Null;
    };
    let Some(tid) = o
        .get("turnItemId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    else {
        return Value::Null;
    };
    let Some(via) = o
        .get("via")
        .and_then(Value::as_str)
        .filter(|&v| v == "start" || v == "steer")
    else {
        return Value::Null;
    };
    json!({ "turnItemId": tid, "via": via })
}

fn apply_dispatch_row(state: &mut ReducerState, row: &Value) {
    let cid = row["clientMessageId"].as_str().unwrap_or("").to_owned();
    let Some(mut sub) = state.submissions.get(&cid).cloned() else {
        return;
    };
    if !dispatch_applies_to_submission(Some(&sub)) {
        return;
    }
    let disp_state = row["state"].as_str().unwrap_or("");
    sub["fence"] = row["fence"].clone();
    sub["dispatchState"] = json!(disp_state);
    sub["providerItemId"] = row["providerItemId"].clone();
    sub["reason"] = match row["reason"].as_str() {
        Some(r) => json!(bound_inline_reason(r)),
        None => Value::Null,
    };
    let rej_fact = if disp_state == "rejected" {
        row.get("rejection").and_then(|v| {
            read_failure_fact(v).or_else(|| {
                v.as_object()
                    .and_then(|o| {
                        o.get("kind")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                    })
                    .map(|k| json!({ "kind": k }))
            })
        })
    } else {
        None
    };
    if let Some(rf) = rej_fact {
        sub["rejection"] = rf;
    } else if let Some(o) = sub.as_object_mut() {
        o.remove("rejection");
    }
    if disp_state == "rejected" {
        if let Some(kept) = row
            .get("keptAsQueuedMessageId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            sub["keptAsQueuedMessageId"] = json!(kept);
        }
    }
    let answered = match (disp_state, row.get("answeredInTurn")) {
        ("rejected", Some(ait)) => Some(read_answered_turn(ait)),
        ("accepted", Some(ait)) if !ait.is_null() => Some(read_answered_turn(ait)),
        _ => None,
    };
    if let Some(a) = answered {
        sub["answeredInTurn"] = a;
    } else if let Some(o) = sub.as_object_mut() {
        o.remove("answeredInTurn");
    }
    sub["resolvedAt"] = if disp_state == "pending" {
        Value::Null
    } else {
        row["ts"].clone()
    };
    if disp_state == "pending" {
        sub["handedOverAt"] = row["ts"].clone();
        state.submissions.insert(cid.clone(), sub.clone());
        place_handed_over_message(state, &sub, row);
        // foldStoppedHistoryCarried
        let carried: Vec<String> = row
            .get("carries")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().filter(|s| !s.is_empty()).map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        if !carried.is_empty() {
            state.stopped_history_carried.insert(cid.clone(), carried);
        } else {
            state.stopped_history_carried.remove(&cid);
        }
    } else if disp_state == "rejected" {
        state.submissions.insert(cid.clone(), sub.clone());
        place_rejected_message(state, &cid, row);
    } else {
        state.submissions.insert(cid.clone(), sub.clone());
    }
    if let Some(mut s) = state.submissions.get(&cid).cloned() {
        if row.get("recovered").and_then(Value::as_bool) == Some(true) {
            s["recovered"] = json!(true);
        } else if let Some(o) = s.as_object_mut() {
            o.remove("recovered");
        }
        state.submissions.insert(cid.clone(), s.clone());
        if disp_state == "accepted" {
            note_turn_accepted(state, &s);
        }
    }
    if disp_state == "accepted" {
        if let Some(pid) = row["providerItemId"].as_str().filter(|s| !s.is_empty()) {
            state.aliases.insert(pid.to_owned(), submission_key(&cid));
            state.receipts.insert(
                cid.clone(),
                json!({
                    "clientMessageId": cid,
                    "providerItemId": pid,
                    "cursor": { "epoch": row["epoch"], "sequence": row["seq"] },
                    "acceptedAt": row["ts"],
                }),
            );
        }
    }
}

fn note_turn_accepted(state: &mut ReducerState, sub: &Value) {
    if let Some(acc) = sub.get("acceptedSequence").and_then(Value::as_i64) {
        state.latest_accepted_turn_sequence = state.latest_accepted_turn_sequence.max(acc);
        if state.submission_is_personal(sub) {
            state.seed_person_acceptance(acc);
        }
    }
}

fn place_handed_over_message(state: &mut ReducerState, sub: &Value, row: &Value) {
    if sub.get("handoverRecorded").and_then(Value::as_bool) != Some(true) {
        return;
    }
    let cid = sub["clientMessageId"].as_str().unwrap_or("");
    let item_id = submission_key(cid);
    let Some(item) = state.items.get(&item_id).cloned() else {
        return;
    };
    let scope = row
        .get("turnScope")
        .cloned()
        .unwrap_or_else(|| state.derived_scope_for(&item["body"]));
    let place = json!({
        "sequence": row["seq"],
        "observedAt": row["ts"],
        "turnScope": scope,
    });
    let mut updated = item.as_object().cloned().unwrap_or_default();
    updated.remove("sequenceIndex");
    updated.insert("sequence".to_owned(), row["seq"].clone());
    updated.insert("observedAt".to_owned(), row["ts"].clone());
    updated.insert("turnScope".to_owned(), scope);
    state.items.insert(item_id.clone(), Value::Object(updated));
    state.refresh_echo_claim(cid);
    if sub.get("queuedMessageId").is_some() {
        state.queued_hand_off_places.insert(cid.to_owned(), place);
    }
}

fn place_rejected_message(state: &mut ReducerState, cid: &str, row: &Value) {
    if row["state"].as_str() != Some("rejected") {
        return;
    }
    let item_id = submission_key(cid);
    let Some(item) = state.items.get(&item_id).cloned() else {
        return;
    };
    let mut updated = item.as_object().cloned().unwrap_or_default();
    updated.remove("sequenceIndex");
    updated.insert("sequence".to_owned(), row["seq"].clone());
    updated.insert("observedAt".to_owned(), row["ts"].clone());
    updated.insert("turnScope".to_owned(), json!({ "kind": "thread" }));
    state.items.insert(item_id, Value::Object(updated));
    state.refresh_echo_claim(cid);
}

pub fn dispatch_applies_to_submission(submission: Option<&Value>) -> bool {
    submission.is_some_and(|s| {
        let ds = s["dispatchState"].as_str();
        ds != Some("rejected") && ds != Some("accepted")
    })
}

pub fn proven_unwritten(submission: &Value) -> bool {
    let ho = submission.get("handoverRecorded").and_then(Value::as_bool) == Some(true)
        && submission.get("handedOverAt").is_none();
    if ho {
        return true;
    }
    let never_reached = read_failure_fact(&submission["rejection"])
        .and_then(|f| f.get("neverReachedAgent").and_then(Value::as_bool))
        == Some(true);
    never_reached && submission.get("answeredInTurn").is_none()
}

pub fn queued_hand_off_outcome(submission: &Value) -> &'static str {
    if classify_dispatch_rejection(submission).1.is_some() {
        return "returned";
    }
    if proven_unwritten(submission) {
        "waiting"
    } else {
        "inDoubt"
    }
}

pub fn queued_hand_off_in_doubt(submission: &Value) -> bool {
    if submission["dispatchState"].as_str() == Some("rejected") {
        queued_hand_off_outcome(submission) == "inDoubt"
    } else {
        dispatch_applies_to_submission(Some(submission)) && !proven_unwritten(submission)
    }
}

pub fn fold_queued_hand_off_in_doubt(submission: &mut Value) {
    if dispatch_was_withdrawn(Some(submission)) && submission.get("answeredInTurn").is_none() {
        return;
    }
    submission["dispatchState"] = json!("unknown");
    submission["reason"] = json!(DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED);
    submission["recovered"] = json!(true);
    if let Some(o) = submission.as_object_mut() {
        o.remove("rejection");
    }
}

pub fn place_queued_hand_off_in_doubt(state: &mut ReducerState, submission: &Value) {
    let Some(cid) = submission["clientMessageId"].as_str() else {
        return;
    };
    state.normalized_hand_offs.insert(cid.to_owned());
    let item_id = submission_key(cid);
    if let (Some(item), Some(place)) = (
        state.items.get(&item_id).cloned(),
        state.queued_hand_off_places.get(&cid.to_owned()).cloned(),
    ) {
        let mut updated = item.as_object().cloned().unwrap_or_default();
        updated.remove("sequenceIndex");
        if let Some(po) = place.as_object() {
            for (k, v) in po {
                updated.insert(k.clone(), v.clone());
            }
        }
        state.items.insert(item_id, Value::Object(updated));
        state.refresh_echo_claim(cid);
    }
    if dispatch_was_withdrawn(Some(submission)) && submission.get("answeredInTurn").is_none() {
        if let Some(sub) = state.submissions.get_mut(&cid.to_owned()) {
            if let Some(o) = sub.as_object_mut() {
                o.remove("queuedMessageId");
            }
        }
    }
}

fn fold_queue_row(state: &mut ReducerState, row: &Value, marker5: bool) {
    match row["kind"].as_str() {
        Some("queue") => {
            let mid = row["messageId"].as_str().unwrap_or("");
            let chg = &row["change"];
            match chg["op"].as_str() {
                Some("queued") => {
                    let card = queued_card_from_change(state, mid, chg);
                    set_queue_card(state, &card);
                    if let Some(rec) = chg.get("recovers").and_then(Value::as_str) {
                        if state
                            .submissions
                            .get(&rec.to_owned())
                            .and_then(|s| s.get("queuedMessageId").and_then(Value::as_str))
                            == Some(mid)
                        {
                            settle_hand_off_in_doubt(state, rec, row, marker5);
                        }
                    }
                    if let Some(consumed_as) = card.get("consumedAs").and_then(Value::as_str) {
                        settle_hand_off_in_doubt(state, consumed_as, row, marker5);
                    }
                }
                Some("edited") => {
                    if let Some(mut card) = state.queue_cards.get(&mid.to_owned()).cloned() {
                        card["body"] = chg["body"].clone();
                        card["fingerprint"] =
                            json!(send_body_fingerprint(&state.session_id, &chg["body"]));
                        set_queue_card(state, &card);
                    }
                }
                Some("moved") => {
                    if let Some(mut card) = state.queue_cards.get(&mid.to_owned()).cloned() {
                        card["position"] = chg["position"].clone();
                        set_queue_card(state, &card);
                    }
                }
                Some("held") => {
                    if let Some(mut card) = state.queue_cards.get(&mid.to_owned()).cloned() {
                        if card["state"].as_str() == Some("waiting") {
                            card["holdReason"] = chg["holdReason"].clone();
                            set_queue_card(state, &card);
                        }
                    }
                }
                Some("withdrawn") => {
                    if let Some(mut card) = state.queue_cards.get(&mid.to_owned()).cloned() {
                        card["state"] = json!("withdrawn");
                        card["holdReason"] = Value::Null;
                        set_queue_card(state, &card);
                    }
                }
                _ => {}
            }
        }
        Some("submission") => {
            if let Some(qm) = row.get("queuedMessageId").and_then(Value::as_str) {
                if let Some(mut card) = state.queue_cards.get(&qm.to_owned()).cloned() {
                    card["state"] = json!("dispatched");
                    card["holdReason"] = Value::Null;
                    card["consumedAs"] = row["clientMessageId"].clone();
                    card["returnedReason"] = Value::Null;
                    card["returnedRejection"] = Value::Null;
                    set_queue_card(state, &card);
                }
            }
        }
        Some("dispatch") => {
            let cid = row["clientMessageId"].as_str().unwrap_or("");
            if let Some(sub) = state.submissions.get(&cid.to_owned()).cloned() {
                if let Some(qm) = sub.get("queuedMessageId").and_then(Value::as_str) {
                    if let Some(card) = state.queue_cards.get(&qm.to_owned()).cloned() {
                        if card["state"].as_str() == Some("dispatched")
                            && card["consumedAs"].as_str() == Some(cid)
                        {
                            let settled = settled_hand_off(state, card, &sub);
                            set_queue_card(state, &settled);
                            settle_hand_off_in_doubt(state, cid, row, marker5);
                        }
                    }
                }
            }
        }
        Some("item") | Some("lifecycle-batch") => {
            let card_ids: Vec<String> = state.queue_cards.keys().cloned().collect();
            for mid in card_ids {
                if let Some(mut card) = state.queue_cards.get(&mid).cloned() {
                    if card["state"].as_str() == Some("returned")
                        && card["body"].get("command").is_some_and(|v| !v.is_null())
                    {
                        if let Some(cid) = card["consumedAs"].as_str() {
                            if command_turn_reported(state, cid) {
                                card["state"] = json!("withdrawn");
                                set_queue_card(state, &card);
                            }
                        }
                    }
                }
            }
        }
        _ => {}
    }
}

fn command_turn_reported(state: &ReducerState, cid: &str) -> bool {
    let key = format!("orca:command-turn:{cid}");
    state.items.contains_key(&key)
}

fn settled_hand_off(state: &ReducerState, card: Value, sub: &Value) -> Value {
    if sub["dispatchState"].as_str() != Some("rejected") {
        return card;
    }
    let cid = sub["clientMessageId"].as_str().unwrap_or("");
    let reported = command_turn_reported(state, cid);
    let outcome = queued_hand_off_outcome(sub);
    let mut c = card.as_object().cloned().unwrap_or_default();
    match outcome {
        "waiting" => {
            c.insert("state".to_owned(), json!("waiting"));
            c.insert("holdReason".to_owned(), Value::Null);
            c.insert("consumedAs".to_owned(), Value::Null);
        }
        "inDoubt" => {}
        _ => {
            if c.get("body")
                .and_then(|b| b.get("command"))
                .is_some_and(|v| !v.is_null())
                && reported
            {
                c.insert("state".to_owned(), json!("withdrawn"));
            } else {
                c.insert("state".to_owned(), json!("returned"));
                c.insert("returnedReason".to_owned(), sub["reason"].clone());
                c.insert(
                    "returnedRejection".to_owned(),
                    sub.get("rejection").cloned().unwrap_or(Value::Null),
                );
            }
        }
    }
    Value::Object(c)
}

fn settle_hand_off_in_doubt(state: &mut ReducerState, cid: &str, _row: &Value, marker5: bool) {
    let Some(mut sub) = state.submissions.get(&cid.to_owned()).cloned() else {
        return;
    };
    let in_doubt = if marker5 {
        sub["dispatchState"].as_str() == Some("rejected")
            && queued_hand_off_outcome(&sub) == "inDoubt"
    } else {
        queued_hand_off_in_doubt(&sub)
    };
    if in_doubt {
        if !marker5 {
            state.input_presentations.insert(cid.to_owned());
        }
        place_queued_hand_off_in_doubt(state, &sub);
        if marker5 {
            fold_queued_hand_off_in_doubt(&mut sub);
            state.submissions.insert(cid.to_owned(), sub);
        }
    }
}

fn set_queue_card(state: &mut ReducerState, card: &Value) {
    let mid = card["messageId"].as_str().unwrap_or("").to_owned();
    let prior = state.queue_cards.get(&mid).cloned();
    if prior.as_ref() == Some(card) {
        return;
    }
    state.queue_cards.insert(mid.clone(), card.clone());
    state.queue_revision += 1;
    let last_seq = state.last_sequence;
    if let Some(mut legacy) = state.legacy.take() {
        legacy.ensure(state);
        legacy.refresh_current(state, card);
        let unchanged_place = prior
            .as_ref()
            .is_some_and(|p| same_queue_card_place(p, card));
        if !unchanged_place {
            if !state.input_cards.contains_key(&mid) {
                state.input_cards.insert(
                    mid.clone(),
                    InputCard {
                        introduced: legacy.lineage_at(last_seq),
                        baseline_coord: Some(card["queuedAt"].clone()),
                    },
                );
            }
            legacy.index_card(state, card);
        }
        if !legacy.reconstructing {
            if let Some(c) = state.input_cards.get_mut(&mid) {
                c.baseline_coord = None;
            }
            if card["state"].as_str() == Some("withdrawn") {
                state.input_cards.remove(&mid);
            }
        }
        state.legacy = Some(legacy);
    }
}

fn same_queue_card_place(a: &Value, b: &Value) -> bool {
    a["position"] == b["position"]
        && a["state"] == b["state"]
        && a["holdReason"] == b["holdReason"]
        && a["consumedAs"] == b["consumedAs"]
        && a["queuedAt"].get("epoch") == b["queuedAt"].get("epoch")
        && a["queuedAt"].get("sequence") == b["queuedAt"].get("sequence")
        && a["body"].get("command").is_some_and(|v| !v.is_null())
            == b["body"].get("command").is_some_and(|v| !v.is_null())
        && a["body"].get("from").is_some_and(|v| !v.is_null())
            == b["body"].get("from").is_some_and(|v| !v.is_null())
}

fn queued_card_from_change(state: &ReducerState, mid: &str, chg: &Value) -> Value {
    let mut obj = Map::new();
    obj.insert("messageId".to_owned(), json!(mid));
    obj.insert("position".to_owned(), chg["position"].clone());
    obj.insert("body".to_owned(), chg["body"].clone());
    obj.insert(
        "fingerprint".to_owned(),
        json!(send_body_fingerprint(&state.session_id, &chg["body"])),
    );
    obj.insert("state".to_owned(), json!("waiting"));
    obj.insert(
        "holdReason".to_owned(),
        chg.get("holdReason")
            .filter(|v| v.is_string())
            .cloned()
            .unwrap_or(Value::Null),
    );
    obj.insert("returnedReason".to_owned(), Value::Null);
    obj.insert("returnedRejection".to_owned(), Value::Null);
    obj.insert("consumedAs".to_owned(), Value::Null);
    let qa = match chg.get("queuedAt").and_then(Value::as_object) {
        Some(o)
            if o.get("epoch").is_some_and(Value::is_string)
                && o.get("sequence").is_some_and(Value::is_number) =>
        {
            json!({ "epoch": o["epoch"], "sequence": o["sequence"] })
        }
        _ => Value::Null,
    };
    obj.insert("queuedAt".to_owned(), qa);
    if let Some(opts) = read_execution_options(chg.get("options")) {
        obj.insert("options".to_owned(), opts);
    }
    if let Some(ts) = chg.get("targetSelection").filter(|v| v.is_object()) {
        obj.insert("targetSelection".to_owned(), ts.clone());
    }
    if let Some(dm) = chg.get("deliveryMode").and_then(Value::as_str) {
        obj.insert("deliveryMode".to_owned(), json!(dm));
    }
    if let Some(un) = chg.get("unattended").and_then(Value::as_bool) {
        obj.insert("unattended".to_owned(), json!(un));
    }
    if let Some(rec) = chg.get("recovers").and_then(Value::as_str) {
        obj.insert("recovers".to_owned(), json!(rec));
    }

    let mut card = Value::Object(obj);
    let attempt = chg
        .get("attempt")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    if let Some(att) = attempt {
        if let Some(sub) = state.submissions.get(&att.to_owned()) {
            card["state"] = json!("dispatched");
            card["holdReason"] = Value::Null;
            card["consumedAs"] = json!(att);
            return settled_hand_off(state, card, sub);
        }
    }
    if let Some(ret) = chg.get("returned").and_then(Value::as_object) {
        let rej = ret.get("rejection").and_then(|v| {
            read_failure_fact(v).or_else(|| {
                v.as_object()
                    .and_then(|o| {
                        o.get("kind")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                    })
                    .map(|k| json!({ "kind": k }))
            })
        });
        let recovers = card.get("recovers").is_some();
        let independent = recovers
            && attempt.is_none()
            && rej.as_ref().and_then(|r| r["kind"].as_str()) == Some("unconfirmed");
        card["state"] = json!(if independent { "waiting" } else { "returned" });
        card["holdReason"] = if independent {
            json!(HELD_DELIVERY_UNCONFIRMED)
        } else {
            Value::Null
        };
        card["consumedAs"] = attempt.map(|a| json!(a)).unwrap_or(Value::Null);
        card["returnedReason"] = ret
            .get("reason")
            .filter(|v| v.is_string())
            .cloned()
            .unwrap_or(Value::Null);
        card["returnedRejection"] = rej.unwrap_or(Value::Null);
        return card;
    }
    if let Some(att) = attempt {
        card["state"] = json!("dispatched");
        card["holdReason"] = Value::Null;
        card["consumedAs"] = json!(att);
    }
    card
}

fn fold_input_obligations(state: &mut ReducerState, row: &Value, dispatch_applies: bool) {
    let kind = row["kind"].as_str().unwrap_or("");
    if kind == "submission" {
        if let Some(cid) = row["clientMessageId"].as_str() {
            state
                .input_sources
                .insert(cid.to_owned(), InputSource::Submission(row.clone()));
            if let Some(fam) = row.get("queuedMessageId").and_then(Value::as_str) {
                if let Some(prior_id) = state
                    .family_original(fam)
                    .and_then(|o| o["clientMessageId"].as_str())
                    .map(str::to_owned)
                {
                    state.input_candidates.remove(&prior_id);
                }
            }
            state.refresh_link(cid);
        }
    }
    if kind == "dispatch" && !dispatch_applies {
        return;
    }
    if kind == "dispatch" && row["state"].as_str() == Some("pending") {
        if let Some(cid) = row["clientMessageId"].as_str() {
            let source = state.input_sources.get(&cid.to_owned());
            let body = source.and_then(|s| s.body());
            let scope = body.map(|b| state.derived_scope_for(b));
            let mut handover = row.as_object().cloned().unwrap_or_default();
            if let Some(ref sc) = scope {
                if sc.get("kind").and_then(Value::as_str) == Some("turn") {
                    let tid = sc["turnItemId"].as_str().unwrap_or("");
                    let running = state
                        .items
                        .get(&tid.to_owned())
                        .and_then(|it| read_turn(&it["body"]))
                        .and_then(|t| t["state"].as_str())
                        == Some("running");
                    let row_has_turn = row
                        .get("turnScope")
                        .and_then(|ts| ts.get("kind"))
                        .and_then(Value::as_str)
                        == Some("turn");
                    if running && !row_has_turn {
                        handover.insert("turnScope".to_owned(), sc.clone());
                    }
                }
            }
            state
                .input_handovers
                .insert(cid.to_owned(), Value::Object(handover));
        }
    }
    if kind == "submission" || kind == "dispatch" {
        if let Some(cid) = row["clientMessageId"].as_str() {
            if kind == "dispatch" && row["state"].as_str() == Some("rejected") {
                if let Some(mut send) = state.submissions.get(&cid.to_owned()).cloned() {
                    let has_fam = state
                        .input_sources
                        .get(&cid.to_owned())
                        .and_then(|s| s.family())
                        .is_some();
                    if has_fam && queued_hand_off_outcome(&send) == "inDoubt" {
                        state.normalized_hand_offs.insert(cid.to_owned());
                        state.input_rejections.insert(cid.to_owned(), row.clone());
                        fold_queued_hand_off_in_doubt(&mut send);
                        state.submissions.insert(cid.to_owned(), send);
                    }
                }
            }
            state.refresh_input_candidate(cid);
        }
    }
    if kind == "queue" && row["change"]["op"].as_str() == Some("queued") {
        if let Some(rec) = row["change"].get("recovers").and_then(Value::as_str) {
            state.input_candidates.remove(rec);
        }
        if let Some(att) = row["change"].get("attempt").and_then(Value::as_str) {
            state.refresh_input_candidate(att);
        }
    }

    let batch_items: Vec<Value> = match kind {
        "item" => vec![row.clone()],
        "lifecycle-batch" => row["mutations"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter(|m| m["kind"].as_str() == Some("item"))
                    .map(|m| {
                        let mut merged = row.as_object().cloned().unwrap_or_default();
                        if let Some(mo) = m.as_object() {
                            for (k, v) in mo {
                                merged.insert(k.clone(), v.clone());
                            }
                        }
                        merged.insert("kind".to_owned(), json!("item"));
                        Value::Object(merged)
                    })
                    .collect()
            })
            .unwrap_or_default(),
        _ => Vec::new(),
    };
    for item in &batch_items {
        if item.get("agentId").is_some_and(|v| !v.is_null()) {
            continue;
        }
        let iid = item["itemId"].as_str().unwrap_or("");
        if state.items.get(&iid.to_owned()).and_then(|i| i.get("body")) != item.get("body") {
            continue;
        }
        let turn = read_turn(&item["body"]);
        let frame = if item["body"].get("kind").and_then(Value::as_str) == Some("status") {
            item["body"].get("providerFrame")
        } else {
            None
        };
        if let Some(t) = turn {
            state.input_ends.insert(
                iid.to_owned(),
                json!({ "kind": "item", "turnId": t.get("turnId").cloned().unwrap_or(Value::Null) }),
            );
        }
        let turn_ended = turn.is_some_and(|t| {
            let st = t["state"].as_str();
            st != Some("running") && st != Some("unverifiable")
        });
        let attempt_ended = frame.is_some_and(|fr| {
            fr.get("provider").and_then(Value::as_str) == Some("codex")
                && fr.get("kind").and_then(Value::as_str) == Some("notification:error")
                && fr["payload"].get("truncated").and_then(Value::as_bool) != Some(true)
                && fr["payload"]
                    .get("head")
                    .and_then(Value::as_str)
                    .and_then(|h| serde_json::from_str::<Value>(h).ok())
                    .and_then(|p| p.get("willRetry").and_then(Value::as_bool))
                    != Some(true)
        });
        if turn_ended || attempt_ended {
            let tid = turn
                .and_then(|t| t.get("turnId").cloned())
                .unwrap_or(Value::Null);
            state
                .input_ends
                .insert(iid.to_owned(), json!({ "kind": "item", "turnId": tid }));
            let ef = item
                .get("executionOwner")
                .or_else(|| item.get("ownerFence"))
                .or_else(|| item.get("fence"))
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let candidates: Vec<(String, Value)> = state
                .input_candidates
                .iter()
                .filter_map(|cid| {
                    let s = state.submissions.get(cid)?;
                    if s["fence"].as_i64() == Some(ef) {
                        Some((cid.clone(), s.clone()))
                    } else {
                        None
                    }
                })
                .collect();
            let latest = candidates
                .iter()
                .map(|(cid, s)| {
                    state
                        .input_handovers
                        .get(cid)
                        .and_then(|h| h["seq"].as_i64())
                        .or_else(|| s.get("submittedSequence").and_then(Value::as_i64))
                        .unwrap_or(0)
                })
                .max()
                .unwrap_or(0);
            let item_seq = item["seq"].as_i64().unwrap_or(0);
            let target = if item["turnScope"].get("kind").and_then(Value::as_str) == Some("turn") {
                item["turnScope"]["turnItemId"].as_str().unwrap_or(iid)
            } else {
                iid
            };
            let user_item_id = turn.and_then(|t| t.get("userItemId").and_then(Value::as_str));
            for (cid, send) in candidates {
                let ho = state.input_handovers.get(&cid);
                let src = state.input_sources.get(&cid);
                let after = ho
                    .and_then(|h| h["seq"].as_i64())
                    .or_else(|| {
                        if send.get("handoverRecorded").and_then(Value::as_bool) == Some(true) {
                            Some(i64::MAX)
                        } else {
                            src.and_then(|s| s.sequence())
                        }
                    })
                    .unwrap_or(i64::MAX);
                let scope = ho
                    .and_then(|h| h.get("turnScope"))
                    .or_else(|| src.and_then(|s| s.scope()));
                let matches = if scope.and_then(|s| s.get("kind").and_then(Value::as_str))
                    == Some("turn")
                {
                    scope.and_then(|s| s.get("turnItemId").and_then(Value::as_str)) == Some(target)
                } else if let Some(uid) = user_item_id {
                    uid == submission_key(&cid)
                } else {
                    after == latest
                };
                if matches && item_seq > after {
                    state.input_ended.insert(cid);
                }
            }
        }
    }

    if kind == "tombstone" {
        if let Some(se) = row.get("stopEvent").filter(|v| v.is_object()) {
            let iid = row["itemId"].as_str().unwrap_or("");
            let prev = state.input_ends.get(&iid.to_owned());
            if prev.is_some_and(|p| p["kind"].as_str() == Some("stop") && p["event"] == *se) {
                return;
            }
            state
                .input_ends
                .insert(iid.to_owned(), json!({ "kind": "stop", "event": se }));
            let row_fence = row["fence"].as_i64().unwrap_or(0);
            let row_seq = row["seq"].as_i64().unwrap_or(0);
            let is_user_stop = se.get("reason").and_then(Value::as_str) == Some("user-stop");
            if is_user_stop {
                let stop_turn_id = se.get("turnId").and_then(Value::as_str);
                let cids: Vec<String> = state.input_candidates.iter().cloned().collect();
                for cid in cids {
                    let Some(ho) = state.input_handovers.get(&cid) else {
                        continue;
                    };
                    if ho["fence"].as_i64() != Some(row_fence)
                        || row_seq <= ho["seq"].as_i64().unwrap_or(0)
                    {
                        continue;
                    }
                    let scope = ho.get("turnScope");
                    let tid = if scope.and_then(|s| s.get("kind").and_then(Value::as_str))
                        == Some("turn")
                    {
                        let stid = scope
                            .and_then(|s| s.get("turnItemId").and_then(Value::as_str))
                            .unwrap_or("");
                        let end = state.input_ends.get(&stid.to_owned());
                        if end.is_some_and(|e| e["kind"].as_str() == Some("item")) {
                            end.and_then(|e| e["turnId"].as_str()).map(str::to_owned)
                        } else {
                            state
                                .items
                                .get(&stid.to_owned())
                                .and_then(|i| read_turn(&i["body"]))
                                .and_then(|t| {
                                    t.get("turnId").and_then(Value::as_str).map(str::to_owned)
                                })
                        }
                    } else {
                        None
                    };
                    if stop_turn_id.is_none() || tid.as_deref() == stop_turn_id {
                        state.input_ended.insert(cid);
                    }
                }
            }
        }
    }
}

// ============================================================================
// Outcome table decoding (formats 1 / 2 / 3)
// ============================================================================

struct AdmittedRecord {
    seq: i64,
    field: String,
    key_str: String,
    entry_key: Value,
    #[allow(dead_code)]
    format: i64,
    ordinal: String,
    kept: Value,
    deleted: bool,
}

fn valid_ordinal(ord: &str) -> bool {
    if ord == PREFIX_ORDINAL {
        return true;
    }
    let bytes = ord.as_bytes();
    if bytes.len() != 34 || bytes[0] != b's' || bytes[17] != b':' {
        return false;
    }
    bytes[1..17].iter().all(u8::is_ascii_digit) && bytes[18..34].iter().all(u8::is_ascii_digit)
}

fn decode_outcome_row(
    seq: Value,
    field: Value,
    entry_key_raw: Value,
    format: Value,
    ordinal: Value,
    value_json: Value,
    deleted: Value,
) -> Result<AdmittedRecord, RestoreErr> {
    let decode_err = || {
        RestoreErr::Damage(JournalDamage {
            sequence: 1,
            cause: "unparseable-row",
        })
    };
    let (
        Some(seq),
        Some(field),
        Some(entry_key_s),
        Some(format),
        Some(ordinal),
        Some(value_json_s),
        Some(del_num),
    ) = (
        seq.as_i64().filter(|&n| n >= 1),
        field.as_str().map(str::to_owned),
        entry_key_raw.as_str().map(str::to_owned),
        format.as_i64().filter(|&n| n >= 1),
        ordinal.as_str().map(str::to_owned),
        value_json.as_str().map(str::to_owned),
        deleted.as_i64().filter(|&n| n == 0 || n == 1),
    )
    else {
        return Err(decode_err());
    };
    if !valid_ordinal(&ordinal) {
        return Err(decode_err());
    }
    let deleted = del_num == 1;
    let Ok(entry_key) = serde_json::from_str::<Value>(&entry_key_s) else {
        return Err(decode_err());
    };
    if format > JOURNAL_OUTCOME_FORMAT {
        return Err(RestoreErr::Newer(1));
    }
    // Deleted records must store "null"; anything else is unknown (newer)
    if deleted {
        if value_json_s != "null" {
            return Err(RestoreErr::Newer(1));
        }
        return Ok(AdmittedRecord {
            seq,
            field,
            key_str: entry_key_s,
            entry_key,
            format,
            ordinal,
            kept: Value::Null,
            deleted: true,
        });
    }
    let Ok(kept) = serde_json::from_str::<Value>(&value_json_s) else {
        return Err(decode_err());
    };

    // Admit collection / scalar membership strictly by format
    let is_native = matches!(field.as_str(), "inputEntries" | "inputCards");
    if is_native && format < 2 {
        return Err(RestoreErr::Newer(1));
    }
    if field == "$" {
        let Some(ks) = entry_key.as_str() else {
            return Err(RestoreErr::Newer(1));
        };
        if !matches!(
            ks,
            "sessionId"
                | "epoch"
                | "lastSequence"
                | "lastActivityAt"
                | "oldestSequence"
                | "highestFence"
                | "contextBoundary"
                | "derivedTurnScope"
                | "latestAcceptedTurnSequence"
                | "queuePauseMarks"
                | "historyOrigin"
                | "queue"
        ) {
            return Err(RestoreErr::Newer(1));
        }
        if ks == "queuePauseMarks" && format < 3 && kept.get("manualStop").is_some() {
            return Err(RestoreErr::Newer(1));
        }
        if ks == "queuePauseMarks" && !validate_pause_marks(&kept, format == 3) {
            return Err(decode_err());
        }
    } else if !matches!(
        field.as_str(),
        "items"
            | "itemFences"
            | "itemExecutionOwners"
            | "providerActivityAt"
            | "tombstones"
            | "removedTurnIds"
            | "submissions"
            | "receipts"
            | "aliases"
            | "itemEchoes"
            | "appliedSettlementIds"
            | "stoppedHistoryCarried"
            | "queuedHandOffPlaces"
            | "normalizedHandOffs"
            | "queue.cards"
            | "inputEntries"
            | "inputCards"
    ) {
        return Err(RestoreErr::Newer(1));
    } else {
        if !entry_key.is_string() && !entry_key.is_number() {
            return Err(decode_err());
        }
        let stored_key = if field == "items" {
            kept.get("itemId")
        } else {
            kept.as_array().and_then(|a| a.first())
        };
        if stored_key != Some(&entry_key) {
            return Err(decode_err());
        }
        if field == "queue.cards" && format < 3 {
            if let Some(card_obj) = kept
                .as_array()
                .and_then(|a| a.get(1))
                .and_then(Value::as_object)
            {
                if card_obj.contains_key("deliveryMode") || card_obj.contains_key("unattended") {
                    return Err(RestoreErr::Newer(1));
                }
            }
        }
        if is_native && !entry_key.as_str().is_some_and(|s| !s.is_empty()) {
            return Err(decode_err());
        }
    }

    Ok(AdmittedRecord {
        seq,
        field,
        key_str: entry_key_s,
        entry_key,
        format,
        ordinal,
        kept,
        deleted,
    })
}

fn validate_pause_marks(v: &Value, allow_manual_stop: bool) -> bool {
    let Some(o) = v.as_object() else {
        return false;
    };
    let known = |k: &str| {
        matches!(
            k,
            "cleared" | "latestStop" | "resumedSequence" | "reopenedSequence"
        ) || (allow_manual_stop && k == "manualStop")
    };
    if o.keys().any(|k| !known(k)) {
        return false;
    }
    o.get("resumedSequence").is_some_and(Value::is_number)
        && o.get("reopenedSequence").is_some_and(Value::is_number)
        && o.contains_key("latestStop")
}

fn read_journal_outcomes(
    db: &Connection,
    session_id: &str,
    epoch: &str,
    source: &OutcomeSource,
    baseline: Option<ReducerState>,
) -> Result<ReducerState, RestoreErr> {
    let mut newest_stmt = db.prepare_cached(
        "SELECT seq, field, entry_key, format, ordinal, value_json, deleted
         FROM journal_outcomes
         WHERE generation = ? AND (field, entry_key) > (?, ?) AND seq <= ?
         ORDER BY field, entry_key, seq DESC LIMIT 1",
    )?;
    let mut after_field = String::new();
    let mut after_key = String::new();
    let mut fields: BTreeMap<String, Vec<AdmittedRecord>> = BTreeMap::new();
    let mut replaced_keys: HashSet<(String, String)> = HashSet::new();
    let mut card_introductions: HashMap<String, i64> = HashMap::new();

    loop {
        let row = newest_stmt
            .query_row(
                params![source.generation, &after_field, &after_key, source.through],
                |r| {
                    Ok((
                        val_ref_to_json(r.get_ref(0)?),
                        val_ref_to_json(r.get_ref(1)?),
                        val_ref_to_json(r.get_ref(2)?),
                        val_ref_to_json(r.get_ref(3)?),
                        val_ref_to_json(r.get_ref(4)?),
                        val_ref_to_json(r.get_ref(5)?),
                        val_ref_to_json(r.get_ref(6)?),
                    ))
                },
            )
            .optional()?;
        let Some((seq, fld, ek, fmt, ord, vj, del)) = row else {
            break;
        };
        let rec = decode_outcome_row(seq, fld, ek, fmt, ord, vj, del)?;
        after_field = rec.field.clone();
        after_key = rec.key_str.clone();
        if rec.deleted || rec.ordinal != PREFIX_ORDINAL {
            if let Some(ks) = rec.entry_key.as_str() {
                replaced_keys.insert((rec.field.clone(), ks.to_owned()));
            }
        }
        if rec.field == "queue.cards" && rec.ordinal.starts_with('s') {
            if let (Some(ks), Ok(intro)) =
                (rec.entry_key.as_str(), rec.ordinal[1..17].parse::<i64>())
            {
                card_introductions.insert(ks.to_owned(), intro);
            }
        }
        fields.entry(rec.field.clone()).or_default().push(rec);
    }

    let recoveries: Vec<(String, String)> = baseline
        .as_ref()
        .map(|b| {
            b.queue_cards
                .iter()
                .filter_map(|(id, c)| {
                    c.get("recovers")
                        .and_then(Value::as_str)
                        .map(|r| (id.clone(), r.to_owned()))
                })
                .collect()
        })
        .unwrap_or_default();

    let (mut state, prefix_entries, prefix_cards, prefix_base, prefix_person_acc) = match baseline {
        Some(mut b) => {
            let entries = std::mem::take(&mut b.input_entries);
            let cards = std::mem::take(&mut b.input_cards);
            let base = b.legacy.as_ref().map_or(0, |l| l.lineage_at(0));
            let pa = b.person_accepted_sequence;
            (b, entries, cards, base, pa)
        }
        None => (
            ReducerState::new("", ""),
            OrderedMap::default(),
            OrderedMap::default(),
            0,
            0,
        ),
    };

    if let Some(scalars) = fields.get("$") {
        for s in scalars {
            let Some(k) = s.entry_key.as_str() else {
                continue;
            };
            apply_scalar(&mut state, k, &s.kept)?;
        }
    }
    state.last_sequence = source.through;

    for (field, recs) in &mut fields {
        if field == "$" || field == "inputEntries" || field == "inputCards" {
            continue;
        }
        recs.sort_by(|a, b| a.ordinal.cmp(&b.ordinal));
        for rec in recs.iter() {
            if rec.deleted || rec.ordinal != PREFIX_ORDINAL {
                remove_collection_entry(&mut state, field, &rec.entry_key);
            }
            if !rec.deleted {
                insert_collection_entry(&mut state, field, &rec.kept)?;
            }
        }
    }

    for field in ["inputEntries", "inputCards"] {
        if let Some(recs) = fields.get_mut(field) {
            recs.sort_by(|a, b| a.ordinal.cmp(&b.ordinal));
            for rec in recs.iter() {
                if rec.deleted {
                    if let Some(ks) = rec.entry_key.as_str() {
                        if field == "inputEntries" {
                            state.input_entries.remove(&ks.to_owned());
                        } else {
                            state.input_cards.remove(&ks.to_owned());
                        }
                    }
                } else if let Some(arr) = rec.kept.as_array() {
                    if arr.len() >= 2 {
                        if let Some(id) = arr[0].as_str() {
                            if field == "inputEntries" {
                                state.input_entries.insert(
                                    id.to_owned(),
                                    InputEntry {
                                        context: arr[1]["context"].clone(),
                                        witness_card_id: arr[1]
                                            .get("witnessCardId")
                                            .and_then(Value::as_str)
                                            .map(str::to_owned),
                                    },
                                );
                            } else {
                                state.input_cards.insert(
                                    id.to_owned(),
                                    InputCard {
                                        introduced: arr[1]["introduced"].as_i64().unwrap_or(0),
                                        baseline_coord: arr[1]
                                            .get("baseline")
                                            .and_then(|b| b.get("coordinate"))
                                            .cloned(),
                                    },
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    if state.session_id != session_id || state.epoch != epoch {
        return Err(RestoreErr::Damage(JournalDamage {
            sequence: 1,
            cause: "unparseable-row",
        }));
    }

    // Inherit recovery links from raw prefix unless key replaced in tail
    for (id, recovers) in recoveries {
        if !replaced_keys.contains(&("queue.cards".to_owned(), id.clone())) {
            if let Some(card) = state.queue_cards.get_mut(&id) {
                card["recovers"] = json!(recovers);
            }
        }
    }

    // restoreJournalNativeState
    if source.format < 2 {
        for (id, own) in prefix_entries.iter() {
            if state
                .submissions
                .get(id)
                .and_then(|s| s["dispatchState"].as_str())
                == Some("pending")
                && !replaced_keys.contains(&("submissions".to_owned(), id.clone()))
                && (own.context["source"]["epoch"].as_str() != Some(state.epoch.as_str())
                    || own.context["source"]["sequence"].as_i64()
                        == state
                            .submissions
                            .get(id)
                            .and_then(|s| s["acceptedSequence"].as_i64()))
            {
                state.input_entries.insert(id.clone(), own.clone());
            }
        }
        for (id, card) in prefix_cards.iter() {
            if !state.queue_cards.contains_key(id)
                && !replaced_keys.contains(&("queue.cards".to_owned(), id.clone()))
            {
                state.input_cards.insert(id.clone(), card.clone());
            }
        }
        let qcards: Vec<(String, Value)> = state
            .queue_cards
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        for (id, card) in qcards {
            let known = if !replaced_keys.contains(&("queue.cards".to_owned(), id.clone())) {
                prefix_cards.get(&id).cloned()
            } else {
                None
            };
            if let Some(k) = known {
                state.input_cards.insert(id, k);
            } else if let Some(&intro_at) = card_introductions.get(&id) {
                state.input_cards.insert(
                    id,
                    InputCard {
                        introduced: prefix_base + intro_at,
                        baseline_coord: Some(card["queuedAt"].clone()),
                    },
                );
            }
        }
        let subs: Vec<(String, Value)> = state
            .submissions
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        for (id, entry) in subs {
            let seq = entry
                .get("acceptedSequence")
                .or_else(|| entry.get("submittedSequence"))
                .and_then(Value::as_i64);
            if !state.input_entries.contains_key(&id)
                && is_queued_submission(&entry)
                && entry.get("queuedMessageId").is_none()
            {
                if let Some(sq) = seq {
                    state.input_entries.insert(
                        id,
                        InputEntry {
                            context: json!({
                                "source": { "epoch": state.epoch, "sequence": sq },
                                "basis": "observed",
                                "cut": prefix_base + sq,
                            }),
                            witness_card_id: None,
                        },
                    );
                }
            }
        }
    }

    let entry_keys: Vec<String> = state.input_entries.keys().cloned().collect();
    for id in entry_keys {
        if let Some(entry) = state.input_entries.get_mut(&id) {
            if entry.context["basis"].as_str() == Some("legacy") {
                entry.context["basis"] = json!("observed");
            }
        }
    }

    let mut nt = NewestTurnState::default();
    nt.initialize_from_items(&state);
    state.newest_turn = nt;
    state.ordinals.clear();
    state.next_ordinal = 0;
    state.kept_cards.clear();
    state.kept_by_sub.clear();
    state.linked_families.clear();
    state.sub_family.clear();
    state.echo_fingerprints.clear();
    state.retired_echo_claims.clear();
    state.accepted_handover_at = 0;

    if source.format < 3 {
        let mut legacy = LegacyOrderState::new();
        legacy.reconstructing = true;
        // restoreJournalInputPlaces
        let drop_entries: Vec<String> = state
            .input_entries
            .keys()
            .filter(|id| {
                state
                    .submissions
                    .get(*id)
                    .and_then(|s| s["dispatchState"].as_str())
                    != Some("pending")
            })
            .cloned()
            .collect();
        for id in drop_entries {
            state.input_entries.remove(&id);
        }
        legacy.ensure(&state);
        legacy.restore_frontier(
            state.last_sequence,
            &state.input_entries,
            &state.input_cards,
        );
        state.legacy = Some(legacy);
    }

    state.seed_person_acceptance(prefix_person_acc);
    let sub_ids: Vec<String> = state.submissions.keys().cloned().collect();
    for id in sub_ids {
        state.refresh_after(&id);
    }

    let legacy_cards = read_legacy_cards_list(db, &state.session_id, &state)?;
    let mut legacy_cards_map = HashMap::new();
    for c in &legacy_cards {
        if let Some(id) = c["messageId"].as_str() {
            legacy_cards_map.insert(id.to_owned(), c.clone());
        }
    }
    if let Some(mut legacy) = state.legacy.take() {
        legacy.overlay(&state, &legacy_cards);
        state.legacy = Some(legacy);
    }
    let mut extra_person_acc = state.person_accepted_sequence;
    for card in &legacy_cards {
        let mid = card["messageId"].as_str().unwrap_or("");
        if state.queue_cards.contains_key(&mid.to_owned()) {
            continue;
        }
        if let Some(cid) = card.get("consumedAs").and_then(Value::as_str) {
            if let Some(send) = state.submissions.get(&cid.to_owned()) {
                if send["dispatchState"].as_str() == Some("accepted")
                    && submission_personal_for_restore(
                        db,
                        &state,
                        Some(source),
                        &legacy_cards_map,
                        send,
                    )?
                {
                    extra_person_acc =
                        extra_person_acc.max(send["acceptedSequence"].as_i64().unwrap_or(0));
                }
            }
        }
    }
    state.seed_person_acceptance(extra_person_acc);
    finish_reconstruction(&mut state);
    Ok(state)
}

fn apply_scalar(state: &mut ReducerState, key: &str, v: &Value) -> Result<(), RestoreErr> {
    let err = || {
        RestoreErr::Damage(JournalDamage {
            sequence: 1,
            cause: "unparseable-row",
        })
    };
    match key {
        "sessionId" => state.session_id = v.as_str().ok_or_else(err)?.to_owned(),
        "epoch" => state.epoch = v.as_str().ok_or_else(err)?.to_owned(),
        "lastSequence" => state.last_sequence = v.as_i64().ok_or_else(err)?,
        "lastActivityAt" => {
            state.last_activity_at = v
                .as_i64()
                .or_else(|| v.as_f64().map(|f| f as i64))
                .ok_or_else(err)?
        }
        "oldestSequence" => state.oldest_sequence = v.as_i64().ok_or_else(err)?,
        "contextBoundary" => state.context_boundary = v.as_i64().unwrap_or(1),
        "highestFence" => state.highest_fence = v.as_i64().ok_or_else(err)?,
        "derivedTurnScope" => state.derived_turn_scope = v.as_str().map(str::to_owned),
        "latestAcceptedTurnSequence" => {
            state.latest_accepted_turn_sequence = v.as_i64().ok_or_else(err)?
        }
        "historyOrigin" => state.history_origin = if v.is_null() { None } else { Some(v.clone()) },
        "queue" => {
            state.queue_revision = v.get("revision").and_then(Value::as_i64).ok_or_else(err)?
        }
        "queuePauseMarks" => {
            let mut m = QueuePauseMarks {
                latest_stop: v.get("latestStop").filter(|x| !x.is_null()).cloned(),
                manual_stop: if v.get("manualStop").is_some() {
                    Some(v.get("manualStop").filter(|x| !x.is_null()).cloned())
                } else {
                    None
                },
                resumed_sequence: v
                    .get("resumedSequence")
                    .and_then(Value::as_i64)
                    .unwrap_or(0),
                reopened_sequence: v
                    .get("reopenedSequence")
                    .and_then(Value::as_i64)
                    .unwrap_or(0),
                cleared: None,
            };
            if let Some(c) = v.get("cleared").and_then(Value::as_object) {
                m.cleared = Some(QueueClearMark {
                    sequence: c.get("sequence").and_then(Value::as_i64).unwrap_or(0),
                    operation_id: c
                        .get("operationId")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_owned(),
                    message_ids: c
                        .get("messageIds")
                        .and_then(Value::as_array)
                        .map(|a| {
                            a.iter()
                                .filter_map(|x| x.as_str().map(str::to_owned))
                                .collect()
                        })
                        .unwrap_or_default(),
                    lifted: c.get("lifted").and_then(Value::as_bool) == Some(true),
                });
            }
            state.queue_pause_marks = m;
        }
        _ => {}
    }
    Ok(())
}

fn remove_collection_entry(state: &mut ReducerState, field: &str, key: &Value) {
    match field {
        "items" => {
            if let Some(k) = key.as_str() {
                state.items.remove(&k.to_owned());
            }
        }
        "itemFences" => {
            if let Some(k) = key.as_str() {
                state.item_fences.remove(&k.to_owned());
            }
        }
        "itemExecutionOwners" => {
            if let Some(k) = key.as_str() {
                state.item_execution_owners.remove(&k.to_owned());
            }
        }
        "providerActivityAt" => {
            if let Some(k) = key.as_i64() {
                state.provider_activity_at.remove(&k);
            }
        }
        "tombstones" => {
            if let Some(k) = key.as_str() {
                state.tombstones.remove(&k.to_owned());
            }
        }
        "removedTurnIds" => {
            if let Some(k) = key.as_str() {
                state.removed_turn_ids.remove(&k.to_owned());
            }
        }
        "submissions" => {
            if let Some(k) = key.as_str() {
                state.submissions.remove(&k.to_owned());
            }
        }
        "receipts" => {
            if let Some(k) = key.as_str() {
                state.receipts.remove(&k.to_owned());
            }
        }
        "aliases" => {
            if let Some(k) = key.as_str() {
                state.aliases.remove(&k.to_owned());
            }
        }
        "itemEchoes" => {
            if let Some(k) = key.as_str() {
                state.item_echoes.remove(&k.to_owned());
            }
        }
        "appliedSettlementIds" => {
            if let Some(k) = key.as_str() {
                state.applied_settlement_ids.remove(&k.to_owned());
            }
        }
        "stoppedHistoryCarried" => {
            if let Some(k) = key.as_str() {
                state.stopped_history_carried.remove(&k.to_owned());
            }
        }
        "queuedHandOffPlaces" => {
            if let Some(k) = key.as_str() {
                state.queued_hand_off_places.remove(&k.to_owned());
            }
        }
        "normalizedHandOffs" => {
            if let Some(k) = key.as_str() {
                state.normalized_hand_offs.remove(&k.to_owned());
            }
        }
        "queue.cards" => {
            if let Some(k) = key.as_str() {
                state.queue_cards.remove(&k.to_owned());
            }
        }
        _ => {}
    }
}

fn insert_collection_entry(
    state: &mut ReducerState,
    field: &str,
    kept: &Value,
) -> Result<(), RestoreErr> {
    match field {
        "items" => {
            if let Some(k) = kept["itemId"].as_str() {
                state.items.insert(k.to_owned(), kept.clone());
            }
        }
        "itemFences" => {
            if let Some(arr) = kept.as_array() {
                if let (Some(k), Some(v)) = (
                    arr.first().and_then(Value::as_str),
                    arr.get(1).and_then(Value::as_i64),
                ) {
                    state.item_fences.insert(k.to_owned(), v);
                }
            }
        }
        "itemExecutionOwners" => {
            if let Some(arr) = kept.as_array() {
                if let (Some(k), Some(v)) = (
                    arr.first().and_then(Value::as_str),
                    arr.get(1).and_then(Value::as_i64),
                ) {
                    state.item_execution_owners.insert(k.to_owned(), v);
                }
            }
        }
        "providerActivityAt" => {
            if let Some(arr) = kept.as_array() {
                if let (Some(k), Some(v)) = (
                    arr.first().and_then(Value::as_i64),
                    arr.get(1).and_then(Value::as_i64),
                ) {
                    state.provider_activity_at.insert(k, v);
                }
            }
        }
        "tombstones" => {
            if let Some(arr) = kept.as_array() {
                if let (Some(k), Some(v)) = (
                    arr.first().and_then(Value::as_str),
                    arr.get(1).and_then(Value::as_i64),
                ) {
                    state.tombstones.insert(k.to_owned(), v);
                }
            }
        }
        "removedTurnIds" => {
            if let Some(k) = kept
                .as_array()
                .and_then(|a| a.first())
                .and_then(Value::as_str)
            {
                state.removed_turn_ids.insert(k.to_owned());
            }
        }
        "submissions" => {
            if let Some(arr) = kept.as_array() {
                if let (Some(k), Some(v)) = (arr.first().and_then(Value::as_str), arr.get(1)) {
                    state.submissions.insert(k.to_owned(), v.clone());
                }
            }
        }
        "receipts" => {
            if let Some(arr) = kept.as_array() {
                if let (Some(k), Some(v)) = (arr.first().and_then(Value::as_str), arr.get(1)) {
                    state.receipts.insert(k.to_owned(), v.clone());
                }
            }
        }
        "aliases" => {
            if let Some(arr) = kept.as_array() {
                if let (Some(k), Some(v)) = (
                    arr.first().and_then(Value::as_str),
                    arr.get(1).and_then(Value::as_str),
                ) {
                    state.aliases.insert(k.to_owned(), v.to_owned());
                }
            }
        }
        "itemEchoes" => {
            if let Some(arr) = kept.as_array() {
                if let Some(k) = arr.first().and_then(Value::as_str) {
                    let val = arr.get(1).cloned().unwrap_or(Value::Null);
                    state.item_echoes.insert(k.to_owned(), val);
                }
            }
        }
        "appliedSettlementIds" => {
            if let Some(k) = kept
                .as_array()
                .and_then(|a| a.first())
                .and_then(Value::as_str)
            {
                state.applied_settlement_ids.insert(k.to_owned());
            }
        }
        "stoppedHistoryCarried" => {
            if let Some(arr) = kept.as_array() {
                if let (Some(k), Some(Value::Array(v))) =
                    (arr.first().and_then(Value::as_str), arr.get(1))
                {
                    let list = v
                        .iter()
                        .filter_map(|x| x.as_str().map(str::to_owned))
                        .collect();
                    state.stopped_history_carried.insert(k.to_owned(), list);
                }
            }
        }
        "queuedHandOffPlaces" => {
            if let Some(arr) = kept.as_array() {
                if let (Some(k), Some(v)) = (arr.first().and_then(Value::as_str), arr.get(1)) {
                    state.queued_hand_off_places.insert(k.to_owned(), v.clone());
                }
            }
        }
        "normalizedHandOffs" => {
            if let Some(k) = kept
                .as_array()
                .and_then(|a| a.first())
                .and_then(Value::as_str)
            {
                state.normalized_hand_offs.insert(k.to_owned());
            }
        }
        "queue.cards" => {
            if let Some(arr) = kept.as_array() {
                if let (Some(k), Some(v)) = (arr.first().and_then(Value::as_str), arr.get(1)) {
                    state.queue_cards.insert(k.to_owned(), v.clone());
                }
            }
        }
        _ => {}
    }
    Ok(())
}

// ============================================================================
// Historical input & person acceptance restoration
// ============================================================================

fn restore_retained_inputs(
    db: &Connection,
    state: &mut ReducerState,
    source: &OutcomeSource,
    prefix_revisions: Option<&HashMap<String, i64>>,
    accepted_prefix: &HashMap<String, Value>,
) -> Result<(), RestoreErr> {
    let mut first_stmt = db.prepare_cached(
        "SELECT seq, field, entry_key, format, ordinal, value_json, deleted
         FROM journal_outcomes WHERE generation = ? AND field = ? AND entry_key = ?
         AND seq <= ? ORDER BY seq LIMIT 1",
    )?;
    let mut keys_stmt = db.prepare_cached(
        "SELECT entry_key FROM journal_outcomes
         WHERE generation = ? AND field = 'submissions' AND entry_key > ? AND seq <= ?
         ORDER BY entry_key, seq DESC LIMIT 1",
    )?;
    let mut admissions: Vec<(i64, String, InputSource)> = Vec::new();
    let mut after = String::new();
    loop {
        let key_str: Option<String> = keys_stmt
            .query_row(params![source.generation, &after, source.through], |r| {
                r.get(0)
            })
            .optional()?;
        let Some(kstr) = key_str else {
            break;
        };
        after = kstr.clone();
        let Ok(Value::String(known_id)) = serde_json::from_str::<Value>(&kstr) else {
            continue;
        };
        if state.input_sources.contains_key(&known_id) {
            continue;
        }
        let rec_row = first_stmt
            .query_row(
                params![source.generation, "submissions", &kstr, source.through],
                |r| {
                    Ok((
                        val_ref_to_json(r.get_ref(0)?),
                        val_ref_to_json(r.get_ref(1)?),
                        val_ref_to_json(r.get_ref(2)?),
                        val_ref_to_json(r.get_ref(3)?),
                        val_ref_to_json(r.get_ref(4)?),
                        val_ref_to_json(r.get_ref(5)?),
                        val_ref_to_json(r.get_ref(6)?),
                    ))
                },
            )
            .optional()?;
        let Some((seq_v, fld_v, ek_v, fmt_v, ord_v, vj_v, del_v)) = rec_row else {
            continue;
        };
        if !matches!(fmt_v.as_i64(), Some(1) | Some(2) | Some(3)) || del_v.as_i64() != Some(0) {
            continue;
        }
        let val = decode_outcome_row(seq_v, fld_v, ek_v, fmt_v, ord_v, vj_v, del_v)?;
        let Some(arr) = val.kept.as_array() else {
            continue;
        };
        let (Some(id), Some(sub)) = (arr.first().and_then(Value::as_str), arr.get(1)) else {
            continue;
        };
        if let Some(cur) = state.submissions.get(&id.to_owned()) {
            if cur["payloadFingerprint"] != sub["payloadFingerprint"]
                || cur["submittedSequence"] != sub["submittedSequence"]
                || cur["submittedAt"] != sub["submittedAt"]
            {
                continue;
            }
        }
        let item_key = serde_json::to_string(&submission_key(id)).unwrap_or_default();
        let item_r = first_stmt
            .query_row(
                params![source.generation, "items", &item_key, source.through],
                |r| {
                    Ok((
                        val_ref_to_json(r.get_ref(0)?),
                        val_ref_to_json(r.get_ref(1)?),
                        val_ref_to_json(r.get_ref(2)?),
                        val_ref_to_json(r.get_ref(3)?),
                        val_ref_to_json(r.get_ref(4)?),
                        val_ref_to_json(r.get_ref(5)?),
                        val_ref_to_json(r.get_ref(6)?),
                    ))
                },
            )
            .optional()?;
        let fence_r = first_stmt
            .query_row(
                params![source.generation, "itemFences", &item_key, source.through],
                |r| {
                    Ok((
                        val_ref_to_json(r.get_ref(0)?),
                        val_ref_to_json(r.get_ref(1)?),
                        val_ref_to_json(r.get_ref(2)?),
                        val_ref_to_json(r.get_ref(3)?),
                        val_ref_to_json(r.get_ref(4)?),
                        val_ref_to_json(r.get_ref(5)?),
                        val_ref_to_json(r.get_ref(6)?),
                    ))
                },
            )
            .optional()?;
        let (Some(ir), Some(fr)) = (item_r, fence_r) else {
            continue;
        };
        if !matches!(ir.3.as_i64(), Some(1) | Some(2) | Some(3))
            || !matches!(fr.3.as_i64(), Some(1) | Some(2) | Some(3))
            || ir.6.as_i64() != Some(0)
            || fr.6.as_i64() != Some(0)
            || ir.0.as_i64() != Some(val.seq)
            || fr.0.as_i64() != Some(val.seq)
        {
            continue;
        }
        let item_val = decode_outcome_row(ir.0, ir.1, ir.2, ir.3, ir.4, ir.5, ir.6)?.kept;
        let fence_val = decode_outcome_row(fr.0, fr.1, fr.2, fr.3, fr.4, fr.5, fr.6)?.kept;
        let Some(fence) = fence_val
            .as_array()
            .and_then(|a| a.get(1))
            .and_then(Value::as_i64)
        else {
            continue;
        };
        let sub_fp = send_body_fingerprint(&state.session_id, &item_val["body"]);
        let ok = item_val["itemId"].as_str() == Some(submission_key(id).as_str())
            && item_val["revision"].as_i64() == Some(0)
            && item_val["sequence"].as_i64() == Some(val.seq)
            && item_val["observedAt"] == sub["submittedAt"]
            && sub["submittedSequence"].as_i64() == Some(val.seq)
            && sub["dispatchState"].as_str() == Some("pending")
            && (sub.get("handoverRecorded").and_then(Value::as_bool) != Some(true)
                || sub.get("acceptedSequence").and_then(Value::as_i64) == Some(val.seq))
            && sub["resolvedAt"].is_null()
            && sub["providerItemId"].is_null()
            && sub["reason"].is_null()
            && Some(fence) == sub["fence"].as_i64()
            && item_val["body"].get("kind").and_then(Value::as_str) == Some("message")
            && sub["payloadFingerprint"].as_str() == Some(sub_fp.as_str());
        if !ok {
            continue;
        }
        admissions.push((
            val.seq,
            id.to_owned(),
            InputSource::OutcomeAdmission {
                seq: val.seq,
                item: item_val,
                submission: sub.clone(),
                fence,
            },
        ));
    }
    admissions.sort_by_key(|a| a.0);
    for (_, id, adm) in admissions {
        state.input_sources.insert(id, adm);
    }

    let mut ordered: Vec<(String, InputSource)> = state
        .input_sources
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    ordered.sort_by_key(|(_, a)| a.sequence().unwrap_or(0));

    let mut families: HashMap<String, Vec<(String, i64)>> = HashMap::new();
    let empty_cards = HashMap::new();
    for (id, adm) in &ordered {
        if let Some(fam) = adm.family() {
            families
                .entry(fam.to_owned())
                .or_default()
                .push((id.clone(), adm.sequence().unwrap_or(i64::MAX)));
        }
        state.refresh_link(id);
        let send = state.submissions.get(id).cloned();
        let acc_pre = accepted_prefix.get(id).cloned();
        for accepted in [send.as_ref(), acc_pre.as_ref()].into_iter().flatten() {
            if accepted["dispatchState"].as_str() == Some("accepted") {
                let acc_seq = accepted
                    .get("acceptedSequence")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                if acc_seq > state.person_accepted_sequence
                    && submission_personal_for_restore(
                        db,
                        state,
                        Some(source),
                        &empty_cards,
                        accepted,
                    )?
                {
                    state.seed_person_acceptance(acc_seq);
                }
            }
        }
        if adm.family().is_some() {
            if let Some(s) = send {
                if s["dispatchState"].as_str() == Some("unknown")
                    && s.get("recovered").and_then(Value::as_bool) == Some(true)
                    && s["reason"].as_str() == Some(DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED)
                {
                    state.input_rejections.insert(id.clone(), s);
                }
            }
        }
    }

    let mut card_first = db.prepare_cached(
        "SELECT seq, field, entry_key, format, ordinal, value_json, deleted FROM journal_outcomes
         WHERE generation=? AND field='queue.cards' AND entry_key=? AND seq<=? ORDER BY seq LIMIT 1",
    )?;
    let mut latest_sub = db.prepare_cached(
        "SELECT seq FROM journal_outcomes
         WHERE generation=? AND field='submissions' AND entry_key=? AND seq<=? ORDER BY seq DESC LIMIT 1",
    )?;
    let mut card_keys = db.prepare_cached(
        "SELECT entry_key FROM journal_outcomes
         WHERE generation=? AND field='queue.cards' AND entry_key>? AND seq<=? ORDER BY entry_key, seq DESC LIMIT 1",
    )?;
    let mut card_after = String::new();
    loop {
        let key_s: Option<String> = card_keys
            .query_row(
                params![source.generation, &card_after, source.through],
                |r| r.get(0),
            )
            .optional()?;
        let Some(ks) = key_s else { break };
        card_after = ks.clone();
        let row = card_first
            .query_row(params![source.generation, &ks, source.through], |r| {
                Ok((
                    val_ref_to_json(r.get_ref(0)?),
                    val_ref_to_json(r.get_ref(1)?),
                    val_ref_to_json(r.get_ref(2)?),
                    val_ref_to_json(r.get_ref(3)?),
                    val_ref_to_json(r.get_ref(4)?),
                    val_ref_to_json(r.get_ref(5)?),
                    val_ref_to_json(r.get_ref(6)?),
                ))
            })
            .optional()?;
        let Some((seq_v, fld_v, ek_v, fmt_v, ord_v, vj_v, del_v)) = row else {
            continue;
        };
        if del_v.as_i64() != Some(0) {
            continue;
        }
        let val = decode_outcome_row(seq_v, fld_v, ek_v, fmt_v, ord_v, vj_v, del_v)?;
        if val.ordinal == PREFIX_ORDINAL {
            continue;
        }
        let Some(arr) = val.kept.as_array() else {
            continue;
        };
        let (Some(id), Some(card)) = (arr.first().and_then(Value::as_str), arr.get(1)) else {
            continue;
        };
        let empty = Vec::new();
        let members = families.get(id).unwrap_or(&empty);
        let latest = members
            .iter()
            .rfind(|(_, sq)| *sq < val.seq)
            .map(|(cid, _)| cid.as_str());
        let send = latest.and_then(|l| state.submissions.get(&l.to_owned()));
        let dec_seq: Option<i64> = if let Some(l) = latest {
            let lk = serde_json::to_string(l).unwrap_or_default();
            latest_sub
                .query_row(params![source.generation, &lk, source.through], |r| {
                    r.get(0)
                })
                .optional()?
        } else {
            None
        };
        let terminal_before_sel = send.is_some_and(|s| match s["dispatchState"].as_str() {
            Some("accepted") => {
                let rseq = latest
                    .and_then(|l| state.receipts.get(&l.to_owned()))
                    .and_then(|r| r["cursor"]["sequence"].as_i64())
                    .or(dec_seq)
                    .unwrap_or(i64::MAX);
                rseq < val.seq
            }
            Some("rejected") => dec_seq.is_some_and(|ds| ds < val.seq),
            _ => false,
        });
        let selected = card["consumedAs"].as_str().map(str::to_owned).or_else(|| {
            if card["holdReason"].as_str() == Some(HELD_DELIVERY_UNCONFIRMED)
                && !terminal_before_sel
            {
                latest.map(str::to_owned)
            } else {
                None
            }
        });
        if let Some(sel) = selected {
            state.input_presentations.insert(sel.clone());
            if card["consumedAs"].is_null()
                && card["holdReason"].as_str() == Some(HELD_DELIVERY_UNCONFIRMED)
            {
                if let Some(cur) = state.queue_cards.get_mut(&id.to_owned()) {
                    cur["recovers"] = json!(sel);
                }
            }
        }
    }

    let q_pairs: Vec<(String, Option<String>)> = state
        .queue_cards
        .iter()
        .map(|(_, card)| {
            (
                card["messageId"].as_str().unwrap_or("").to_owned(),
                card["consumedAs"].as_str().map(str::to_owned),
            )
        })
        .collect();
    for (_, cas) in q_pairs {
        if let Some(c) = cas {
            if state.normalized_hand_offs.contains(&c) {
                state.input_presentations.insert(c);
            }
        }
    }

    let mut removals_stmt = db.prepare_cached(
        "SELECT seq, field, entry_key, format, ordinal, value_json, deleted FROM journal_outcomes
         WHERE generation=? AND field='tombstones' AND entry_key=? AND seq>? AND seq<=? ORDER BY seq",
    )?;
    let aliases: Vec<(String, String)> = state
        .aliases
        .iter()
        .map(|(p, n)| (p.clone(), n.clone()))
        .collect();
    for (provider, native) in aliases {
        let Some(ParsedItemKey::Orca {
            client_message_id: cid,
        }) = parse_item_key(&native)
        else {
            continue;
        };
        let Some(receipt) = state.receipts.get(&cid) else {
            continue;
        };
        if state.item_echoes.contains_key(&provider) {
            continue;
        }
        if receipt["providerItemId"].as_str() != Some(provider.as_str()) {
            state.input_echoes.insert(native);
            continue;
        }
        let seq = state.input_sources.get(&cid).and_then(|a| a.sequence());
        let item_rev = state
            .items
            .get(&native)
            .and_then(|i| i["revision"].as_i64());
        let (Some(sq), Some(irev)) = (seq, item_rev) else {
            continue;
        };
        let nk = serde_json::to_string(&native).unwrap_or_default();
        let after_s = sq.max(source.prefix);
        let mut rows =
            removals_stmt.query(params![source.generation, &nk, after_s, source.through])?;
        let mut restatements = 0i64;
        while let Some(r) = rows.next()? {
            let adm = decode_outcome_row(
                val_ref_to_json(r.get_ref(0)?),
                val_ref_to_json(r.get_ref(1)?),
                val_ref_to_json(r.get_ref(2)?),
                val_ref_to_json(r.get_ref(3)?),
                val_ref_to_json(r.get_ref(4)?),
                val_ref_to_json(r.get_ref(5)?),
                val_ref_to_json(r.get_ref(6)?),
            )?;
            if !adm.deleted {
                restatements += 1;
            }
        }
        let prefix_rev = prefix_revisions
            .and_then(|m| m.get(&native).copied())
            .unwrap_or(0);
        if irev > prefix_rev + 2 * restatements {
            state.input_echoes.insert(native);
        }
    }

    for (id, _) in ordered {
        state.refresh_input_candidate(&id);
    }
    Ok(())
}

fn restore_historical_person_acceptance(
    db: &Connection,
    state: &mut ReducerState,
    source: &OutcomeSource,
) -> Result<(), RestoreErr> {
    let mut stmt = db.prepare_cached(
        "SELECT seq, field, entry_key, format, ordinal, value_json, deleted
         FROM journal_outcomes WHERE generation=? AND seq>? AND seq<=?
         AND field='submissions' AND deleted=0 ORDER BY seq DESC",
    )?;
    let empty_cards = HashMap::new();
    let initial_seq = state.person_accepted_sequence;
    let mut rows = stmt.query(params![source.generation, initial_seq, source.through])?;
    while let Some(r) = rows.next()? {
        let seq_v = val_ref_to_json(r.get_ref(0)?);
        let Some(seq) = seq_v.as_i64() else {
            return Err(RestoreErr::Damage(JournalDamage {
                sequence: 1,
                cause: "unparseable-row",
            }));
        };
        if seq <= state.person_accepted_sequence {
            break;
        }
        let fld_v = val_ref_to_json(r.get_ref(1)?);
        let del_v = val_ref_to_json(r.get_ref(6)?);
        if fld_v.as_str() != Some("submissions") || del_v.as_i64() != Some(0) {
            continue;
        }
        let val = decode_outcome_row(
            seq_v,
            fld_v,
            val_ref_to_json(r.get_ref(2)?),
            val_ref_to_json(r.get_ref(3)?),
            val_ref_to_json(r.get_ref(4)?),
            val_ref_to_json(r.get_ref(5)?),
            del_v,
        )?;
        let Some(sub) = val.kept.as_array().and_then(|a| a.get(1)) else {
            continue;
        };
        let acc_seq = sub
            .get("acceptedSequence")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        if sub["dispatchState"].as_str() != Some("accepted")
            || acc_seq <= state.person_accepted_sequence
        {
            continue;
        }
        if submission_personal_for_restore(db, state, Some(source), &empty_cards, sub)? {
            state.seed_person_acceptance(acc_seq);
        }
    }
    Ok(())
}

pub fn submission_personal_for_restore(
    db: &Connection,
    state: &ReducerState,
    source: Option<&OutcomeSource>,
    legacy_cards: &HashMap<String, Value>,
    submission: &Value,
) -> Result<bool, RestoreErr> {
    let qm = submission.get("queuedMessageId").and_then(Value::as_str);
    let mut card = qm.and_then(|id| state.queue_cards.get(&id.to_owned()).cloned());
    if card.is_none() {
        if let (Some(id), Some(src)) = (qm, source) {
            let ek = serde_json::to_string(id).unwrap_or_default();
            let row = db
                .prepare_cached(
                    "SELECT seq, field, entry_key, format, ordinal, value_json, deleted
                     FROM journal_outcomes WHERE generation=? AND field='queue.cards' AND entry_key=?
                     AND seq<=? AND deleted=0 ORDER BY seq DESC LIMIT 1",
                )?
                .query_row(params![src.generation, &ek, src.through], |r| {
                    Ok((
                        val_ref_to_json(r.get_ref(0)?),
                        val_ref_to_json(r.get_ref(1)?),
                        val_ref_to_json(r.get_ref(2)?),
                        val_ref_to_json(r.get_ref(3)?),
                        val_ref_to_json(r.get_ref(4)?),
                        val_ref_to_json(r.get_ref(5)?),
                        val_ref_to_json(r.get_ref(6)?),
                    ))
                })
                .optional()?;
            if let Some(rw) = row {
                let decoded = decode_outcome_row(rw.0, rw.1, rw.2, rw.3, rw.4, rw.5, rw.6)?;
                card = decoded.kept.as_array().and_then(|a| a.get(1)).cloned();
            }
        }
    }
    if card.is_none() {
        card = qm.and_then(|id| legacy_cards.get(id).cloned());
    }
    if let Some(ref c) = card {
        let unattended = c.get("unattended").and_then(Value::as_bool) == Some(true);
        let has_from = c["body"].get("from").is_some_and(|v| !v.is_null());
        return Ok(!unattended && !has_from);
    }
    if qm.is_none() {
        return Ok(state.submission_is_personal(submission));
    }
    if !state.legacy_submission_is_personal(submission) {
        return Ok(false);
    }
    let Some(cid) = submission["clientMessageId"].as_str() else {
        return Ok(false);
    };
    let Some(adm) = state.input_sources.get(&cid.to_owned()) else {
        return Ok(false);
    };
    match adm {
        InputSource::Submission(row) => {
            let seq = row["seq"].as_i64().unwrap_or(i64::MAX);
            Ok(seq <= source.map_or(state.last_sequence, |s| s.prefix))
        }
        InputSource::OutcomeAdmission { seq, .. } => {
            let Some(src) = source else { return Ok(false) };
            if *seq > src.through {
                return Ok(false);
            }
            let ek = serde_json::to_string(cid).unwrap_or_default();
            let fmt: Option<i64> = db
                .prepare_cached(
                    "SELECT format FROM journal_outcomes
                     WHERE generation=? AND seq=? AND field='submissions' AND entry_key=? AND deleted=0",
                )?
                .query_row(params![src.generation, *seq, &ek], |r| r.get(0))
                .optional()?;
            Ok(matches!(fmt, Some(1) | Some(2)))
        }
    }
}

fn read_legacy_cards_raw(
    db: &Connection,
    session_id: &str,
    state: &ReducerState,
) -> Result<Vec<Value>, ReadError> {
    let mut stmt = db.prepare_cached(
        "SELECT * FROM queued_messages WHERE session_id = ? ORDER BY position ASC",
    )?;
    let col_names: Vec<String> = stmt.column_names().map(|s| s.to_owned()).collect();
    let mut rows = stmt.query([session_id])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let Some(parsed) = parse_queued_message_row_from_sql(r, &col_names)? else {
            continue;
        };
        let row_val = parsed_row_to_value(&parsed);
        if let Some(chg) = legacy_queued_change(state, &row_val) {
            out.push(queued_card_from_change(state, &parsed.message_id, &chg));
        }
    }
    Ok(out)
}

pub fn legacy_queued_change(state: &ReducerState, row: &Value) -> Option<Value> {
    let st = row["state"].as_str().unwrap_or("");
    let mid = row["messageId"].as_str().unwrap_or("");
    let fp = row["fingerprint"].as_str().unwrap_or("");

    // unconfirmedHandOff when state == "waiting"
    let mut unconfirmed_attempt: Option<String> = None;
    let mut unconfirmed_hold: Option<&'static str> = None;
    let mut unconfirmed_recovers: Option<String> = None;

    if st == "waiting" {
        if let Some(vec) = state.linked_families.get(mid) {
            let mut attempts: Vec<(&Value, i64)> = vec
                .iter()
                .filter_map(|(cid, _)| {
                    state.submissions.get(cid).map(|s| {
                        (
                            s,
                            s.get("submittedSequence")
                                .and_then(Value::as_i64)
                                .unwrap_or(0),
                        )
                    })
                })
                .collect();
            attempts.sort_by_key(|(_, seq)| *seq);
            if attempts.iter().any(|(s, _)| queued_hand_off_in_doubt(s)) {
                if let Some((latest, _)) = attempts.last() {
                    let latest_cid = latest["clientMessageId"].as_str().unwrap_or("").to_owned();
                    if queued_hand_off_in_doubt(latest)
                        && latest.get("payloadFingerprint").and_then(Value::as_str) == Some(fp)
                    {
                        unconfirmed_attempt = Some(latest_cid);
                    } else {
                        unconfirmed_hold = Some(HELD_DELIVERY_UNCONFIRMED);
                        if queued_hand_off_in_doubt(latest)
                            && (!dispatch_was_withdrawn(Some(latest))
                                || latest.get("answeredInTurn").is_some())
                        {
                            unconfirmed_recovers = Some(latest_cid);
                        }
                    }
                }
            }
        }
    }

    let attempt = if st == "waiting" {
        unconfirmed_attempt.as_deref()
    } else {
        row["consumedAs"].as_str()
    };
    if st == "withdrawn" || (st == "dispatched" && attempt.is_none()) {
        return None;
    }

    let hold_reason = unconfirmed_hold.or_else(|| {
        if st == "waiting" {
            row["holdReason"].as_str()
        } else {
            None
        }
    });

    let mut chg = Map::new();
    chg.insert("op".to_owned(), json!("queued"));
    chg.insert("body".to_owned(), row["body"].clone());
    chg.insert("position".to_owned(), row["position"].clone());
    chg.insert("queuedAt".to_owned(), row["queuedAt"].clone());
    if let Some(opts) = row.get("options") {
        chg.insert("options".to_owned(), opts.clone());
    }
    if let Some(dm) = row.get("deliveryMode") {
        chg.insert("deliveryMode".to_owned(), dm.clone());
    }
    if let Some(un) = row.get("unattended") {
        chg.insert("unattended".to_owned(), un.clone());
    }
    if let Some(rec) = row.get("recovers") {
        chg.insert("recovers".to_owned(), rec.clone());
    }
    if let Some(hr) = hold_reason {
        chg.insert("holdReason".to_owned(), json!(hr));
    }
    if let Some(att) = attempt {
        chg.insert("attempt".to_owned(), json!(att));
    }
    if let Some(ref rec) = unconfirmed_recovers {
        chg.insert("recovers".to_owned(), json!(rec));
    }
    if st == "returned" && attempt.is_none_or(|a| !state.submissions.contains_key(&a.to_owned())) {
        let mut ret = Map::new();
        ret.insert("reason".to_owned(), row["returnedReason"].clone());
        if !row["returnedRejection"].is_null() {
            ret.insert("rejection".to_owned(), row["returnedRejection"].clone());
        }
        chg.insert("returned".to_owned(), Value::Object(ret));
    }

    let chg_val = Value::Object(chg);
    let card = queued_card_from_change(state, mid, &chg_val);
    let accepted = attempt
        .and_then(|a| state.submissions.get(&a.to_owned()))
        .is_some_and(|s| s["dispatchState"].as_str() == Some("accepted"));
    let card_unanswered = {
        let cst = card["state"].as_str();
        if cst != Some("dispatched") {
            cst != Some("withdrawn")
        } else {
            let hand_off = card["consumedAs"]
                .as_str()
                .and_then(|c| state.submissions.get(&c.to_owned()));
            hand_off.is_none_or(|h| {
                dispatch_applies_to_submission(Some(h)) || queued_hand_off_in_doubt(h)
            })
        }
    };
    if card_unanswered || accepted {
        Some(chg_val)
    } else {
        None
    }
}

pub fn read_legacy_cards_list(
    db: &Connection,
    session_id: &str,
    state: &ReducerState,
) -> Result<Vec<Value>, ReadError> {
    read_legacy_cards_raw(db, session_id, state)
}

fn read_legacy_cards_map(
    db: &Connection,
    session_id: &str,
    submissions: &OrderedMap<String, Value>,
) -> Result<HashMap<String, Value>, ReadError> {
    let mut dummy = ReducerState::new(session_id, "");
    dummy.submissions = submissions.clone();
    let list = read_legacy_cards_raw(db, session_id, &dummy)?;
    let mut map = HashMap::new();
    for c in list {
        if let Some(id) = c["messageId"].as_str() {
            map.insert(id.to_owned(), c);
        }
    }
    Ok(map)
}

fn parsed_row_to_value(p: &ParsedQueuedMessageRow) -> Value {
    let mut obj = Map::new();
    obj.insert("messageId".to_owned(), json!(p.message_id));
    obj.insert("position".to_owned(), json!(p.position));
    obj.insert("body".to_owned(), p.body.clone());
    obj.insert("fingerprint".to_owned(), json!(p.fingerprint));
    obj.insert("state".to_owned(), json!(p.state));
    obj.insert(
        "holdReason".to_owned(),
        p.hold_reason
            .as_ref()
            .map(|s| json!(s))
            .unwrap_or(Value::Null),
    );
    obj.insert(
        "returnedReason".to_owned(),
        p.returned_reason
            .as_ref()
            .map(|s| json!(s))
            .unwrap_or(Value::Null),
    );
    obj.insert(
        "returnedRejection".to_owned(),
        p.returned_rejection.clone().unwrap_or(Value::Null),
    );
    obj.insert(
        "consumedAs".to_owned(),
        p.consumed_as
            .as_ref()
            .map(|s| json!(s))
            .unwrap_or(Value::Null),
    );
    obj.insert(
        "queuedAt".to_owned(),
        p.queued_at.clone().unwrap_or(Value::Null),
    );
    if let Some(ref opts) = p.options {
        obj.insert("options".to_owned(), opts.clone());
    }
    Value::Object(obj)
}

// ============================================================================
// Shared pure item classification helpers
// ============================================================================

pub fn is_live_queue_card(card: &Value, submissions: &OrderedMap<String, Value>) -> bool {
    let st = card["state"].as_str();
    st == Some("waiting")
        || st == Some("returned")
        || (st == Some("dispatched")
            && card
                .get("consumedAs")
                .and_then(Value::as_str)
                .and_then(|c| submissions.get(&c.to_owned()))
                .is_some_and(is_queued_submission))
}

pub fn is_turn_or_clear(item: &Value) -> bool {
    let body = &item["body"];
    read_turn(body).is_some() || is_context_clear(body)
}

pub fn settled_turn_failure(item: &Value) -> bool {
    let Some(turn) = read_turn(&item["body"]) else {
        return false;
    };
    turn["state"].as_str() != Some("running") && turn_outcome(turn) == Some("failure")
}

pub fn is_command_turn_item(item: &Value) -> bool {
    read_turn(&item["body"])
        .and_then(|t| t.get("turnId").and_then(Value::as_str))
        .is_some_and(|tid| tid.starts_with("command:"))
}

pub fn reported_turn_item_id(item: &Value) -> Option<&str> {
    let body = &item["body"];
    let turn_scope = item.get("turnScope")?;
    if body.get("kind").and_then(Value::as_str) != Some("status")
        || turn_scope.get("kind").and_then(Value::as_str) != Some("turn")
        || !is_root_item(item)
    {
        return None;
    }
    let failure_report = if let Some(fk) = body
        .get("failure")
        .and_then(|f| f.get("kind").and_then(Value::as_str))
    {
        !matches!(
            fk,
            "compactionFailed" | "compactionUnconfirmed" | "commandRefused" | "providerRetrying"
        )
    } else {
        body.get("tone").and_then(Value::as_str) == Some("error")
    };
    if !failure_report {
        return None;
    }
    if let Some(ParsedItemKey::Orca {
        client_message_id: cid,
    }) = item["itemId"].as_str().and_then(parse_item_key)
    {
        if cid.starts_with("command-result:") {
            return None;
        }
    }
    turn_scope.get("turnItemId").and_then(Value::as_str)
}

pub fn compare_journal_items_order(a: &Value, b: &Value) -> std::cmp::Ordering {
    let sa = a["sequence"].as_i64().unwrap_or(0);
    let sb = b["sequence"].as_i64().unwrap_or(0);
    sa.cmp(&sb)
        .then_with(|| {
            a.get("sequenceIndex")
                .and_then(Value::as_i64)
                .unwrap_or(0)
                .cmp(&b.get("sequenceIndex").and_then(Value::as_i64).unwrap_or(0))
        })
        .then_with(|| {
            let oa = a["observedAt"].as_f64().unwrap_or(0.0);
            let ob = b["observedAt"].as_f64().unwrap_or(0.0);
            oa.partial_cmp(&ob).unwrap_or(std::cmp::Ordering::Equal)
        })
}

fn compare_turn_sources(a: &TurnSource, b: &TurnSource) -> std::cmp::Ordering {
    compare_journal_items_order(&a.item, &b.item).then_with(|| {
        a.item["itemId"]
            .as_str()
            .unwrap_or("")
            .cmp(b.item["itemId"].as_str().unwrap_or(""))
    })
}

pub fn is_unreadable_load_refusal(load: &JournalLoad) -> Option<ReadError> {
    if let Some(_seq) = load.newer {
        return Some(ReadError::Refusal {
            name: "AgentSessionRefusalError",
            code: "agent_session_journal_unreadable",
            details: json!({ "reason": "journalWrittenByNewerOrca" }),
            message: "Chats were saved by a newer Orca. Update Orca to keep using them.",
        });
    }
    if load.damage.is_some() {
        return Some(ReadError::Refusal {
            name: "AgentSessionRefusalError",
            code: "agent_session_journal_unreadable",
            details: json!({ "reason": "journalCorrupt" }),
            message: "Unable to load this chat.",
        });
    }
    None
}

pub fn source_corruption_or_refusal_tag(err: &ReadError) -> Option<&'static str> {
    match err {
        ReadError::Sqlite(s) if is_sqlite_corruption(s) => Some("journalCorrupt"),
        ReadError::Refusal { code, details, .. } if *code == "agent_session_journal_unreadable" => {
            match details.get("reason").and_then(Value::as_str) {
                Some("journalCorrupt") => Some("journalCorrupt"),
                Some("journalWrittenByNewerOrca") => Some("journalWrittenByNewerOrca"),
                _ => None,
            }
        }
        _ => None,
    }
}
