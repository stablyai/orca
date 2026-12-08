use crate::claude_index::{generation, meta, SearchResult};
use crate::claude_text::cut;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;
use std::time::Instant;
use unicode_normalization::UnicodeNormalization;

const STOP: &str = "a an and are as at be but by for from how i if in into is it its of on or that the this to was were what when where which who why with you your we my me do does did not no can could should would about our us they them there their has have had been being so such then than these those there's im ive dont";
const CANDIDATES: usize = 600;
const EXAMINED_POSTINGS: usize = 10_000;
// Node checks its 12,000-row ceiling between 512-row pages.
const RECENT_SCAN_ROWS: usize = 24 * 512;
const MESSAGE_CANDIDATES: usize = 2000;

pub fn identifier_terms(text: &str, limit: usize) -> Vec<String> {
    static TOKEN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[A-Za-z0-9_./-]+").unwrap());
    static INTERESTING: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"[_./-]|[a-z0-9][A-Z]|^[A-Z]{2,}[0-9_]*$").unwrap());
    let mut terms = Vec::new();
    if limit == 0 {
        return terms;
    }
    let mut seen = HashSet::new();
    for token in TOKEN.find_iter(text).map(|m| m.as_str()) {
        if !(3..=120).contains(&token.len()) || !INTERESTING.is_match(token) {
            continue;
        }
        for piece in token.split(['_', '.', '/', '-']).filter(|p| !p.is_empty()) {
            if push_identifier_term(piece, &mut seen, &mut terms, limit) {
                return terms;
            }
            if piece.bytes().any(|b| b.is_ascii_uppercase())
                && piece.bytes().any(|b| b.is_ascii_lowercase())
            {
                for part in camel_parts(piece) {
                    if push_identifier_term(part, &mut seen, &mut terms, limit) {
                        return terms;
                    }
                }
            }
        }
    }
    terms
}

fn push_identifier_term(
    part: &str,
    seen: &mut HashSet<String>,
    terms: &mut Vec<String>,
    limit: usize,
) -> bool {
    if part.len() >= 2 {
        let lowered = part.to_ascii_lowercase();
        if seen.insert(lowered.clone()) {
            terms.push(lowered);
        }
    }
    terms.len() >= limit
}

// Mirrors /[A-Z]+(?![a-z])|[A-Z][a-z0-9]*|[a-z0-9]+/g from session-search-identifier-split.ts.
fn camel_parts(piece: &str) -> Vec<&str> {
    let bytes = piece.as_bytes();
    let lower_or_digit = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    let mut parts = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        let start = at;
        if bytes[at].is_ascii_uppercase() {
            let mut run = at;
            while run < bytes.len() && bytes[run].is_ascii_uppercase() {
                run += 1;
            }
            let acronym = if run == bytes.len() || !bytes[run].is_ascii_lowercase() {
                Some(run)
            } else if run - at >= 2 {
                Some(run - 1)
            } else {
                None
            };
            match acronym {
                Some(end) => at = end,
                None => {
                    at += 1;
                    while at < bytes.len() && lower_or_digit(bytes[at]) {
                        at += 1;
                    }
                }
            }
        } else {
            while at < bytes.len() && lower_or_digit(bytes[at]) {
                at += 1;
            }
        }
        parts.push(&piece[start..at]);
    }
    parts
}

#[derive(Clone, Deserialize, Serialize)]
struct Plan {
    literal: bool,
    truncated: bool,
    terms: Vec<String>,
    body: Vec<String>,
    phrase: Vec<String>,
}

impl Plan {
    fn new(query: &str, literal_override: Option<bool>) -> Self {
        static TOKEN: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"[\p{L}\p{N}\p{M}\p{Co}_./+-]+").unwrap());
        // JavaScript's \w and \b are ASCII-only, so both are spelled out.
        static LITERAL: LazyLock<Regex> = LazyLock::new(|| {
            const B: &str = r"(?-u:\b)";
            const W: &str = "0-9A-Za-z_";
            Regex::new(&format!(
                r#""[^"]{{3,}}"|'[^']{{3,}}'|[a-z][A-Z]|{B}[A-Z][A-Z0-9]{{2,}}(_[A-Z0-9]+)+{B}|{B}[{W}]{{2,}}[._][{W}]{{2,}}{B}|{B}[{W}.-]+/[{W}/.-]+{B}|{B}[{W}]+\.(ts|tsx|js|jsx|py|rs|go|json|md|sh|yml|yaml|toml|c|cc|h|java|sql){B}|#[0-9]{{3,}}|{B}[A-Z]{{2,6}}-[0-9]{{2,}}{B}|[(){{}};=]|::|->|--[{W}]|{B}(Error|Exception|Traceback|error:|warning:){B}"#
            ))
            .unwrap()
        });
        static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{L}\p{N}\p{Co}]").unwrap());
        let literal = literal_override.unwrap_or_else(|| LITERAL.is_match(query));
        let mut phrase: Vec<_> = TOKEN
            .find_iter(query)
            .map(|m| m.as_str())
            .filter(|t| WORD.is_match(t))
            .take(49)
            .map(str::to_owned)
            .collect();
        let truncated = phrase.len() > 48;
        phrase.truncate(48);
        let stop = |s: &str| {
            STOP.split_ascii_whitespace()
                .any(|x| x.eq_ignore_ascii_case(s))
        };
        let mut body: Vec<_> = phrase
            .iter()
            .filter(|s| literal || !stop(s))
            .cloned()
            .collect();
        if body.len() < 2 {
            body = phrase.clone();
        }
        let mut seen = HashSet::new();
        let mut terms: Vec<_> = body
            .iter()
            .filter(|s| seen.insert((*s).clone()))
            .cloned()
            .collect();
        for term in terms.clone() {
            for extra in identifier_terms(&term, 12) {
                if !stop(&extra) && seen.insert(extra.clone()) {
                    terms.push(extra);
                }
            }
        }
        terms.truncate(64);
        Self {
            literal,
            truncated,
            terms,
            body,
            phrase,
        }
    }
    fn expression(&self, route: &str) -> String {
        let route = route.strip_prefix("typo+").unwrap_or(route);
        let quote = |s: &str| format!("\"{}\"", s.replace('"', "\"\""));
        let terms = if route == "or" {
            &self.terms
        } else {
            &self.phrase
        };
        if route == "phrase" {
            quote(&terms.join(" "))
        } else {
            terms
                .iter()
                .map(|t| quote(t))
                .collect::<Vec<_>>()
                .join(if route == "and" { " AND " } else { " OR " })
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct Hit {
    s: i64,
    m: Option<i64>,
    score: f64,
    d: usize,
}
#[derive(Serialize, Deserialize)]
struct Retrieval {
    plan: Plan,
    route: String,
    #[serde(rename = "repairedTerms", skip_serializing_if = "Option::is_none")]
    repaired_terms: Option<Vec<String>>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Cursor {
    v: u8,
    i: String,
    g: i64,
    r: i64,
    k: String,
    o: usize,
    hits: Vec<Hit>,
    retrieval: Option<Retrieval>,
    incomplete: bool,
    query_truncated: bool,
}

#[derive(Default)]
struct Operators {
    text: String,
    repos: Vec<String>,
    paths: Vec<String>,
}

impl Operators {
    fn parse(mut query: &str) -> Self {
        let mut result = Self::default();
        let mut spans = Vec::new();
        while !query.trim_start().is_empty() {
            query = query.trim_start();
            let operator = query
                .get(..5)
                .filter(|s| s.eq_ignore_ascii_case("repo:") || s.eq_ignore_ascii_case("path:"));
            let operand = if operator.is_some() {
                &query[5..]
            } else {
                query
            };
            let quoted = operand
                .strip_prefix(['"', '\''])
                .and_then(|rest| rest.find(operand.as_bytes()[0] as char))
                .map(|closing| closing + 2);
            let end = quoted
                .unwrap_or_else(|| operand.find(char::is_whitespace).unwrap_or(operand.len()));
            let span = &operand[..end];
            if let Some(operator) = operator {
                let value = if quoted.is_some() {
                    &span[1..span.len() - 1]
                } else {
                    span
                };
                if !value.trim().is_empty() {
                    let terms = if operator.eq_ignore_ascii_case("repo:") {
                        &mut result.repos
                    } else {
                        &mut result.paths
                    };
                    terms.push(value.trim().to_lowercase());
                }
            } else {
                spans.push(span);
            }
            query = &operand[end..];
        }
        result.text = spans.join(" ");
        result
    }

    fn active(&self) -> bool {
        !self.repos.is_empty() || !self.paths.is_empty()
    }

    fn matches(&self, cwd: Option<&str>, file: &str) -> bool {
        if !self.repos.is_empty() {
            let path = cwd
                .unwrap_or("Unknown location")
                .nfc()
                .collect::<String>()
                .replace('\\', "/");
            let parts: Vec<_> = path.split('/').filter(|part| !part.is_empty()).collect();
            let label = if parts.is_empty() {
                path
            } else {
                parts[parts.len().saturating_sub(2)..].join("/")
            };
            let label = label.to_lowercase();
            if self.repos.iter().any(|term| !label.contains(term)) {
                return false;
            }
        }
        if self.paths.is_empty() {
            return true;
        }
        let paths = format!("{} {file}", cwd.unwrap_or_default()).to_lowercase();
        self.paths.iter().all(|term| paths.contains(term))
    }
}

fn prefixes(value: &Value) -> Vec<String> {
    let mut paths: Vec<String> = value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|path| {
            // Node folds macOS paths to NFC before comparing; Linux stays byte-exact.
            if cfg!(target_os = "macos") {
                path.nfc().collect()
            } else {
                path.to_owned()
            }
        })
        .collect();
    paths.sort();
    paths
}

fn matches_scope(paths: &[String], cwd: Option<&str>) -> bool {
    paths.is_empty()
        || cwd.is_some_and(|cwd| {
            paths.iter().any(|p| {
                let p = if p == "/" { p } else { p.trim_end_matches('/') };
                cwd == p
                    || cwd
                        .strip_prefix(p)
                        .is_some_and(|suffix| p == "/" || suffix.starts_with('/'))
            })
        })
}

fn scoped(scope: &str, expression: String) -> String {
    if scope == "conversation" {
        format!("{{user_text assistant_text}}: ({expression})")
    } else {
        expression
    }
}

#[derive(Clone)]
struct Session {
    updated: Option<String>,
    count: i64,
    hash: Option<String>,
    hash_count: i64,
}

struct Candidate {
    hit: Hit,
    updated: Option<String>,
    hash: Option<String>,
    hash_count: i64,
}

impl Session {
    fn candidate(self, id: i64, message: Option<i64>, score: f64) -> Candidate {
        Candidate {
            hit: Hit {
                s: id,
                m: message,
                // Correctly rounded like V8's `Math.log`, so scores match Node to the last bit.
                score: score - 0.02 * pxfm::f_log(1.0 + self.count as f64),
                d: 1,
            },
            updated: self.updated,
            hash: self.hash,
            hash_count: self.hash_count,
        }
    }
}

struct Filter<'a> {
    paths: &'a [String],
    agents: &'a [String],
    since: Option<&'a str>,
    operators: &'a Operators,
    cutoff: Option<i64>,
}

const SESSION_COLUMNS: &str =
    "updated_at,message_count,content_hash,content_hash_count,cwd_key,cwd,file_path,agent,id,(SELECT max(mtime_ms) FROM files WHERE session_row_id=sessions.id)";

impl Filter<'_> {
    fn retained(&self, row: &Row<'_>) -> rusqlite::Result<bool> {
        let mtime: Option<f64> = row.get(9)?;
        Ok(self
            .cutoff
            .is_none_or(|cutoff| mtime.is_some_and(|mtime| mtime >= cutoff as f64)))
    }

    fn accept(&self, row: &Row<'_>) -> rusqlite::Result<Option<Session>> {
        let updated: Option<String> = row.get(0)?;
        let accepted = self.retained(row)?
            && self
                .since
                .is_none_or(|since| updated.as_deref().is_some_and(|updated| updated >= since))
            && (self.agents.is_empty() || self.agents.contains(&row.get(7)?))
            && matches_scope(self.paths, row.get::<_, Option<String>>(4)?.as_deref())
            && (!self.operators.active()
                || self.operators.matches(
                    row.get::<_, Option<String>>(5)?.as_deref(),
                    &row.get::<_, String>(6)?,
                ));
        if !accepted {
            return Ok(None);
        }
        Ok(Some(Session {
            updated,
            count: row.get(1)?,
            hash: row.get(2)?,
            hash_count: row.get(3)?,
        }))
    }

    fn recent(&self, db: &Connection) -> rusqlite::Result<(Vec<Candidate>, bool)> {
        let mut statement = db.prepare(&format!(
            "SELECT {SESSION_COLUMNS} FROM sessions ORDER BY updated_at DESC, id DESC"
        ))?;
        let mut source = statement.query([])?;
        let mut rows = Vec::new();
        let mut scanned = 0;
        while rows.len() < CANDIDATES {
            // Check the ceiling before reading again: an exhausted source at the ceiling is still incomplete.
            if scanned == RECENT_SCAN_ROWS {
                return Ok((rows, true));
            }
            let Some(row) = source.next()? else { break };
            // Node's SQL filters never count toward the scan ceiling.
            let updated: Option<String> = row.get(0)?;
            if !self.retained(row)?
                || self
                    .since
                    .is_some_and(|since| updated.as_deref() < Some(since))
                || !self.agents.is_empty() && !self.agents.contains(&row.get(7)?)
                || !matches_scope(self.paths, row.get::<_, Option<String>>(4)?.as_deref())
            {
                continue;
            }
            scanned += 1;
            if let Some(session) = self.accept(row)? {
                rows.push(session.candidate(row.get(8)?, None, 0.0));
            }
        }
        let full = rows.len() >= CANDIDATES;
        Ok((rows, full))
    }
}

#[derive(Default)]
struct Window {
    rows: Vec<(i64, i64)>,
    after: Option<i64>,
    complete: bool,
}

/// Mirrors session-search-postings.ts: every route and spelling probe shares one posting budget.
struct Postings<'a> {
    db: &'a Connection,
    scope: &'a str,
    filter: &'a Filter<'a>,
    remaining: usize,
    exhausted: bool,
    windows: HashMap<String, Window>,
    sessions: HashMap<i64, Option<Session>>,
}

impl<'a> Postings<'a> {
    fn new(db: &'a Connection, scope: &'a str, filter: &'a Filter<'a>) -> Self {
        Self {
            db,
            scope,
            filter,
            remaining: EXAMINED_POSTINGS,
            exhausted: false,
            windows: HashMap::new(),
            sessions: HashMap::new(),
        }
    }

    /// Up to `limit` admitted (message, session) pairs, newest message first.
    fn matching(&mut self, expression: &str, limit: usize) -> rusqlite::Result<Vec<(i64, i64)>> {
        let mut window = self.windows.remove(expression).unwrap_or_default();
        if window.rows.len() < limit && !window.complete && !self.exhausted {
            self.extend(expression, limit, &mut window)?;
        }
        let rows = window.rows[..window.rows.len().min(limit)].to_vec();
        self.windows.insert(expression.to_owned(), window);
        Ok(rows)
    }

    fn extend(
        &mut self,
        expression: &str,
        limit: usize,
        window: &mut Window,
    ) -> rusqlite::Result<()> {
        let db = self.db;
        let mut postings = db.prepare_cached("SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?1 AND rowid < ?2 ORDER BY rowid DESC")?;
        let mut message = db.prepare_cached("SELECT m.session_row_id FROM messages m JOIN sessions s ON s.id=m.session_row_id WHERE m.id=?1 AND m.role!='tool'")?;
        let mut conversation = db.prepare_cached(
            "SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?1 AND rowid IN (SELECT ?2)",
        )?;
        let mut session = db.prepare_cached(&format!(
            "SELECT {SESSION_COLUMNS} FROM sessions WHERE id=?1"
        ))?;
        let mut source = postings.query(params![expression, window.after.unwrap_or(i64::MAX)])?;
        while let Some(posting) = source.next()? {
            if self.remaining == 0 {
                self.exhausted = true;
                return Ok(());
            }
            self.remaining -= 1;
            let id: i64 = posting.get(0)?;
            window.after = Some(id);
            let Some(owner) = message.query_row([id], |r| r.get::<_, i64>(0)).optional()? else {
                continue;
            };
            if let std::collections::hash_map::Entry::Vacant(entry) = self.sessions.entry(owner) {
                let found = session
                    .query_row([owner], |r| self.filter.accept(r))
                    .optional()?;
                entry.insert(found.flatten());
            }
            if self.sessions[&owner].is_none()
                || self.scope == "conversation"
                    && !conversation
                        .exists(params![scoped(self.scope, expression.to_owned()), id])?
            {
                continue;
            }
            window.rows.push((id, owner));
            if window.rows.len() >= limit {
                return Ok(());
            }
        }
        window.complete = true;
        Ok(())
    }

    /// Admitted rows with their BM25 scores, as (message, session, score).
    fn ranked(&mut self, expression: &str) -> rusqlite::Result<Vec<(i64, i64, f64)>> {
        let rows = self.matching(expression, MESSAGE_CANDIDATES)?;
        let (Some(newest), Some(oldest)) = (rows.first(), rows.last()) else {
            return Ok(Vec::new());
        };
        let weights = if self.scope == "conversation" {
            "3.0,2.0,0.0,0.0"
        } else {
            "3.0,2.0,1.0,1.0"
        };
        // One range cursor keeps BM25's corpus statistics across all admitted rows.
        let mut statement = self.db.prepare(&format!("SELECT rowid,-bm25(messages_fts,{weights}) FROM messages_fts WHERE messages_fts MATCH ?1 AND rowid>=?2 AND rowid<=?3"))?;
        let scores = statement
            .query_map(
                params![
                    scoped(self.scope, expression.to_owned()),
                    oldest.0,
                    newest.0
                ],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, f64>(1)?)),
            )?
            .collect::<rusqlite::Result<HashMap<_, _>>>()?;
        Ok(rows
            .into_iter()
            .map(|(id, owner)| (id, owner, scores.get(&id).copied().unwrap_or(0.0)))
            .collect())
    }

    /// Each session's best message, in order of first appearance.
    fn sessions_for(&self, rows: &[(i64, i64, f64)]) -> Vec<Candidate> {
        let mut order = Vec::new();
        let mut best: HashMap<i64, (i64, f64)> = HashMap::new();
        for &(id, owner, score) in rows {
            match best.get_mut(&owner) {
                None => {
                    order.push(owner);
                    best.insert(owner, (id, score));
                }
                Some(prior) if score > prior.1 || score == prior.1 && id < prior.0 => {
                    *prior = (id, score);
                }
                Some(_) => {}
            }
        }
        order
            .into_iter()
            .filter_map(|owner| {
                let (id, score) = best[&owner];
                let session = self.sessions.get(&owner)?.clone()?;
                Some(session.candidate(owner, Some(id), score))
            })
            .collect()
    }
}

/// Fold identical transcripts; on a full tie the first-seen session wins.
fn collapse(rows: Vec<Candidate>) -> Vec<Candidate> {
    let mut folded: Vec<Candidate> = Vec::new();
    let mut groups: HashMap<String, usize> = HashMap::new();
    for mut row in rows {
        let Some(hash) = row
            .hash
            .clone()
            .filter(|_| (2..8).contains(&row.hash_count))
        else {
            folded.push(row);
            continue;
        };
        let Some(&at) = groups.get(&hash) else {
            groups.insert(hash, folded.len());
            folded.push(row);
            continue;
        };
        let prior = &mut folded[at];
        if row.updated > prior.updated
            || row.updated == prior.updated && row.hit.score > prior.hit.score
        {
            row.hit.d = prior.hit.d + 1;
            *prior = row;
        } else {
            prior.hit.d += 1;
        }
    }
    folded
}

fn snippet(db: &Connection, expression: &str, id: i64) -> rusqlite::Result<(String, bool)> {
    let sql="SELECT snippet(messages_fts,0,'\u{e000}','\u{e001}','…',12),snippet(messages_fts,0,'','','…',12),snippet(messages_fts,1,'\u{e000}','\u{e001}','…',12),snippet(messages_fts,1,'','','…',12),snippet(messages_fts,-1,'\u{e000}','\u{e001}','…',12),snippet(messages_fts,-1,'','','…',12) FROM messages_fts WHERE messages_fts MATCH ?1 AND messages_fts.rowid IN (SELECT ?2)";
    let pair = db
        .query_row(sql, params![expression, id], |r| {
            for at in [0, 2, 4] {
                let marked: String = r.get(at)?;
                let plain: String = r.get(at + 1)?;
                if marked != plain {
                    return Ok((marked, plain));
                }
            }
            Ok((String::new(), String::new()))
        })
        .optional()?
        .unwrap_or_default();
    let mut plain = pair.1.chars().peekable();
    let mut out = String::new();
    let mut shown = 0;
    let mut open = None;
    for c in pair.0.chars() {
        if plain.peek() == Some(&c) {
            if shown == 512 {
                if let Some(start) = open {
                    out.truncate(start);
                }
                return Ok((out, true));
            }
            out.push(c);
            plain.next();
            shown += 1;
        } else if c == '\u{e000}' {
            open = Some(out.len());
            out.push_str("[[");
        } else if c == '\u{e001}' {
            open = None;
            out.push_str("]]");
        } else {
            return Ok((String::new(), false));
        }
    }
    Ok((out, false))
}

pub fn search(
    db: &Connection,
    request: &Value,
    host: &Value,
    cutoff: Option<i64>,
) -> SearchResult<Value> {
    let snapshot = db.unchecked_transaction()?;
    let result = read_page(&snapshot, request, host, cutoff)?;
    snapshot.commit()?;
    Ok(result)
}

fn read_page(
    db: &Connection,
    request: &Value,
    host: &Value,
    cutoff: Option<i64>,
) -> SearchResult<Value> {
    let started = Instant::now();
    if host["kind"] == "unknown" {
        return Ok(json!({"kind":"unavailable","reason":"scope-unknown"}));
    }
    let query = request["query"]
        .as_str()
        .ok_or("A search query is required")?;
    let scope = request["scope"].as_str().unwrap_or("all");
    let filters = &request["filters"];
    let sort = filters["sort"].as_str().unwrap_or("relevance");
    let since = filters["since"].as_str();
    let agents = prefixes(&filters["agents"]);
    let paths = prefixes(if host["kind"] == "resolved" {
        &host["paths"]
    } else {
        &filters["scopePaths"]
    });
    let limit = request["limit"].as_i64().unwrap_or(20).clamp(1, 100) as usize;
    let g = generation(db)?;
    let revision = g - meta(db, "index_maintenance_generation")?
        .parse::<i64>()
        .unwrap_or(0);
    let i = meta(db, "index_incarnation")?;
    let key = URL_SAFE_NO_PAD.encode(Sha256::digest(
        serde_json::to_string(&json!([query, scope, sort, since, agents, paths]))?.as_bytes(),
    ))[..16]
        .to_owned();
    let malformed = || json!({"kind":"malformed-cursor"});
    let stale =
        |expected| json!({"kind":"stale-cursor","generation":g,"expectedGeneration":expected});
    let mut legacy = false;
    let mut next = None;
    let mut offset = 0;
    if let Some(raw) = request["cursor"].as_str() {
        if raw.len() > 256 * 1024 {
            return Ok(malformed());
        }
        if let Some(encoded) = raw.strip_prefix("ss2.") {
            let Ok(c) = URL_SAFE_NO_PAD
                .decode(encoded)
                .ok()
                .and_then(|v| serde_json::from_slice::<Cursor>(&v).ok())
                .ok_or(())
            else {
                return Ok(malformed());
            };
            if c.v != 2
                || c.o >= c.hits.len()
                || c.hits.len() > CANDIDATES
                || c.hits.iter().map(|h| h.s).collect::<HashSet<_>>().len() != c.hits.len()
            {
                return Ok(malformed());
            }
            if c.i != i || c.r != revision {
                return Ok(stale(c.g));
            }
            if c.k != key {
                return Ok(malformed());
            }
            next = Some(c);
        } else {
            let Some(c) = URL_SAFE_NO_PAD
                .decode(raw)
                .ok()
                .and_then(|v| serde_json::from_slice::<Value>(&v).ok())
            else {
                return Ok(malformed());
            };
            let Some(claimed) = c["g"].as_i64() else {
                return Ok(malformed());
            };
            let Some(o) = c["o"].as_u64() else {
                return Ok(malformed());
            };
            if c["k"].as_str().is_none() {
                return Ok(malformed());
            }
            if c["i"] != i || claimed != g {
                return Ok(stale(claimed));
            }
            if c["k"] != key {
                return Ok(malformed());
            }
            offset = o as usize;
            legacy = true;
        }
    }
    let operators = Operators::parse(cut(query, 512));
    let filter = Filter {
        paths: &paths,
        agents: &agents,
        since,
        operators: &operators,
        cutoff,
    };
    let mut cursor = if let Some(frozen) = next {
        frozen
    } else {
        let mut plan = Plan::new(&operators.text, None);
        let mut repaired_terms = None;
        let mut route = "or";
        let mut rows = Vec::new();
        let mut incomplete = false;
        let recent = plan.terms.is_empty() && operators.active();
        if recent {
            (rows, incomplete) = filter.recent(db)?;
        } else if !plan.terms.is_empty() {
            let mut postings = Postings::new(db, scope, &filter);
            let mut retrieve = |plan: &Plan, postings: &mut Postings<'_>| -> SearchResult<_> {
                for attempt in ["phrase", "and", "or"] {
                    if attempt == "phrase" && plan.phrase.len() < 2 && !plan.literal
                        || attempt == "and" && plan.phrase.len() < 2
                    {
                        continue;
                    }
                    let found = postings.ranked(&plan.expression(attempt))?;
                    incomplete |= found.len() >= MESSAGE_CANDIDATES;
                    if !found.is_empty() {
                        return Ok((found, attempt));
                    }
                }
                Ok((Vec::new(), "or"))
            };
            let (mut found, outcome) = retrieve(&plan, &mut postings)?;
            route = outcome;
            if route == "or" {
                let mut seeks = 0;
                let mut phrase = Vec::new();
                let mut altered = false;
                for term in &plan.phrase {
                    let repair = if plan
                        .body
                        .iter()
                        .any(|body| body.to_lowercase() == term.to_lowercase())
                    {
                        let lowered = term.to_lowercase();
                        let mut own = Plan::new(term, None);
                        own.terms
                            .retain(|spelling| spelling.to_lowercase() == lowered);
                        crate::search_spelling::correction(
                            db,
                            term,
                            &own.expression("or"),
                            |expression, limit| Ok(postings.matching(expression, limit)?.len()),
                            &mut seeks,
                        )?
                    } else {
                        None
                    };
                    altered |= repair.is_some();
                    phrase.push(repair.unwrap_or_else(|| term.clone()));
                }
                if altered {
                    let repaired = Plan::new(&phrase.join(" "), Some(plan.literal));
                    let (attempt, outcome) = retrieve(&repaired, &mut postings)?;
                    if !attempt.is_empty() {
                        found = attempt;
                        route = match outcome {
                            "phrase" => "typo+phrase",
                            "and" => "typo+and",
                            _ => "typo+or",
                        };
                        repaired_terms = Some(repaired.body.clone());
                        plan = repaired;
                    }
                }
                incomplete |= seeks >= 4000;
            }
            incomplete |= postings.exhausted;
            rows = postings.sessions_for(&found);
        }
        let mut rows = collapse(rows);
        incomplete |= !recent && rows.len() >= CANDIDATES;
        rows.sort_by(|a, b| {
            (if sort == "newest" || recent {
                std::cmp::Ordering::Equal
            } else {
                b.hit.score.total_cmp(&a.hit.score)
            })
            .then_with(|| b.updated.cmp(&a.updated))
            .then_with(|| a.hit.s.cmp(&b.hit.s))
        });
        rows.truncate(CANDIDATES);
        let rows = rows.into_iter().map(|row| row.hit).collect();
        let query_truncated = plan.truncated || cut(query, 512).len() != query.len();
        Cursor {
            v: 2,
            i: i.clone(),
            g,
            r: revision,
            k: key.clone(),
            o: offset,
            hits: rows,
            retrieval: (!plan.terms.is_empty()).then(|| Retrieval {
                plan,
                route: route.to_owned(),
                repaired_terms,
            }),
            incomplete,
            query_truncated,
        }
    };
    let mut hits = Vec::new();
    let mut truncated = 0;
    // Cursor IDs are untrusted: admit only sessions the fresh path would return for this query.
    let mut eligible = db.prepare_cached(&format!(
        "SELECT {SESSION_COLUMNS} FROM sessions WHERE id=?1"
    ))?;
    let mut stmt=db.prepare_cached("SELECT session_id,file_path,title,cwd,branch,updated_at,message_count,resume_command,agent,codex_home FROM sessions WHERE id=?1 AND (?2 IS NULL OR EXISTS(SELECT 1 FROM files WHERE session_row_id=sessions.id AND mtime_ms>=?2))")?;
    for row in cursor.hits.iter().skip(cursor.o).take(limit) {
        let admitted = eligible
            .query_row(params![row.s], |r| {
                filter.accept(r).map(|session| session.is_some())
            })
            .optional()?
            .unwrap_or(false);
        if !admitted {
            return Ok(malformed());
        }
        let Some((session_id, path, title, cwd, branch, updated, count, resume, agent, codex_home)) =
            stmt.query_row(params![row.s, cutoff], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, i64>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, Option<String>>(9)?,
                ))
            })
            .optional()?
        else {
            return Ok(malformed());
        };
        let mut evidence = Value::Null;
        if let Some(id) = row.m {
            let Some((role,stamp))=db.query_row("SELECT role,ts FROM messages WHERE id=?1 AND session_row_id=?2 AND role!='tool'",params![id,row.s],|r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?))).optional()? else{return Ok(malformed());};
            let (text, cut) = if let Some(ret) = &cursor.retrieval {
                snippet(db, &scoped(scope, ret.plan.expression(&ret.route)), id)?
            } else {
                (String::new(), false)
            };
            truncated += usize::from(cut);
            evidence = json!({"role":role,"timestamp":stamp,"snippet":text});
        }
        let present: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM files WHERE session_row_id=?1)",
            [row.s],
            |record| record.get(0),
        )?;
        let mut hit = json!({"agent":agent,"sessionId":session_id,"title":title,"cwd":cwd,"branch":branch,"updatedAt":updated,"messageCount":count,"score":row.score,"source":{"presence":if present{"present"}else{"unverifiable"},"filePath":path},"evidence":evidence});
        if let Some(home) = codex_home {
            hit["source"]["codexHome"] = json!(home);
        }
        if present {
            hit["resumeCommand"] = json!(resume);
        }
        hits.push(hit);
    }
    cursor.o = cursor.o.saturating_add(limit);
    let more = cursor.o < cursor.hits.len();
    let token = if !more {
        None
    } else if legacy {
        Some(URL_SAFE_NO_PAD.encode(serde_json::to_vec(
            &json!({"i":i,"g":g,"o":cursor.o,"k":key}),
        )?))
    } else {
        Some(format!(
            "ss2.{}",
            URL_SAFE_NO_PAD.encode(serde_json::to_vec(&cursor)?)
        ))
    };
    let mut out = json!({"kind":"results","hits":hits,"page":{"cursor":token,"hasMore":more},"generation":cursor.g,"truncated":{"candidates":cursor.incomplete,"query":cursor.query_truncated,"snippets":truncated,"freshness":false},"durationMs":started.elapsed().as_secs_f64()*1000.0});
    if request["debug"] == true {
        let route = cursor
            .retrieval
            .as_ref()
            .map(|x| x.route.as_str())
            .unwrap_or("or");
        out["debug"] = json!({"route":route,"plannerReport":{"route":route,"scope":scope}});
        if let Some(terms) = cursor
            .retrieval
            .as_ref()
            .and_then(|value| value.repaired_terms.as_ref())
        {
            out["debug"]["repairedTerms"] = json!(terms);
            out["debug"]["plannerReport"]["repairedTerms"] = json!(terms);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::{identifier_terms, search, Cursor, Hit, URL_SAFE_NO_PAD};
    use base64::Engine;
    use serde_json::json;

    #[test]
    fn retention_cutoff_hides_expired_rows_before_cleanup() {
        let path = std::env::temp_dir().join(format!("orca-cutoff-{}.db", uuid::Uuid::new_v4()));
        let init = json!({"databasePath":path,"roots":{}});
        let db = crate::claude_index::open(&init).unwrap().db;
        db.execute_batch("INSERT INTO sessions(agent,session_id,file_path,title,message_count,resume_command,updated_at) VALUES('claude','a','/a','a',1,'r','2026-01-01'); INSERT INTO files(path,byte_offset,mtime_ms,session_row_id) VALUES('/a',0,10,1);").unwrap();
        let hits = |cutoff| {
            search(&db, &json!({"query":"path:/a"}), &json!(null), cutoff).unwrap()["hits"]
                .as_array()
                .unwrap()
                .len()
        };
        assert_eq!((hits(None), hits(Some(11))), (1, 0));
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn resumed_cursor_rejects_sessions_outside_the_filters() {
        let path = std::env::temp_dir().join(format!("orca-resume-{}.db", uuid::Uuid::new_v4()));
        let db = crate::claude_index::open(&json!({"databasePath":path,"roots":{}}))
            .unwrap()
            .db;
        db.execute_batch("INSERT INTO sessions(agent,session_id,file_path,title,message_count,resume_command,updated_at) VALUES('claude','a','/a','a',1,'r','2026-01-03'),('claude','c','/a','c',1,'r','2026-01-02'),('codex','b','/a','b',1,'r','2026-01-01');").unwrap();
        let outside: i64 = db
            .query_row("SELECT id FROM sessions WHERE agent='codex'", [], |r| {
                r.get(0)
            })
            .unwrap();
        let request = json!({"query":"path:/a","limit":1,"filters":{"agents":["claude"]}});
        let first = search(&db, &request, &json!(null), None).unwrap();
        let token = first["page"]["cursor"].as_str().unwrap().to_owned();
        let page = |cursor: &str| {
            search(&db, &json!({"query":"path:/a","limit":1,"filters":{"agents":["claude"]},"cursor":cursor}), &json!(null), None)
                .unwrap()["kind"]
                .clone()
        };
        assert_eq!(page(&token), json!("results"));
        let mut forged: Cursor = serde_json::from_slice(
            &URL_SAFE_NO_PAD
                .decode(token.strip_prefix("ss2.").unwrap())
                .unwrap(),
        )
        .unwrap();
        forged.hits = vec![Hit {
            s: outside,
            m: None,
            score: 0.0,
            d: 0,
        }];
        forged.o = 0;
        let forged = format!(
            "ss2.{}",
            URL_SAFE_NO_PAD.encode(serde_json::to_vec(&forged).unwrap())
        );
        assert_eq!(page(&forged), json!("malformed-cursor"));
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn identifier_terms_match_node_split() {
        assert_eq!(
            identifier_terms("H264 A11 HTML5Parser Abc_Def", 4000),
            ["html5parser", "html", "parser", "abc", "def"]
        );
    }
}
