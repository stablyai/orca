use crate::database_read::value_to_string;
use crate::ipc::ReadError;
use rusqlite::{params, types::ValueRef, Connection, OptionalExtension, Row};
use serde_json::{Map, Value};

const JOURNAL_CONNECTOR_REPLY_PROSE_BYTES: i64 = 32 * 1024;
const OWED_COLUMNS: &str = "account,delivery_id,source,external_id,session_id,epoch,message_id,queued,\
  outcome,answer_delivery_id,turn_item_id,failure_json,links_json,took_ms,turn_started_at,filled_at,cut_turn_id,\
  cut_kind,claim_message_id,tools_ran,empty_retried";

const OUTCOMES: &[&str] = &[
    "answered",
    "quiet",
    "no_answer",
    "interrupted",
    "failed",
    "cancelled",
    "withdrawn",
    "cleared",
    "not_found",
    "unattributed",
    "stop_covered",
];

pub fn read_connector_replies(
    conn: &Connection,
    session_id: Option<&str>,
) -> Result<Vec<Value>, ReadError> {
    if let Some(sid) = session_id {
        let mut stmt = conn.prepare_cached(
            "SELECT * FROM journal_connector_replies WHERE session_id=? AND sent_at IS NULL",
        )?;
        let rows = stmt
            .query_map([sid], reply_row_of)?
            .collect::<Result<Vec<_>, _>>()?;
        collect_ok(rows)
    } else {
        let mut stmt =
            conn.prepare_cached("SELECT * FROM journal_connector_replies WHERE sent_at IS NULL")?;
        let rows = stmt
            .query_map([], reply_row_of)?
            .collect::<Result<Vec<_>, _>>()?;
        collect_ok(rows)
    }
}

pub fn has_unsent_connector_reply(
    conn: &Connection,
    session_id: &str,
    source: &str,
    external_id: &str,
    turn_started_at: i64,
) -> Result<bool, ReadError> {
    Ok(conn
        .query_row(
            "SELECT 1 FROM journal_connector_replies WHERE session_id=? AND sent_at IS NULL \
             AND source=? AND external_id=? AND (turn_started_at=? OR turn_started_at IS NULL) LIMIT 1",
            params![session_id, source, external_id, turn_started_at],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false))
}

pub fn read_owed_connector_replies(
    conn: &Connection,
    account: &str,
    after: Option<&str>,
    limit: i64,
) -> Result<Vec<Value>, ReadError> {
    let sql = format!(
        "SELECT {OWED_COLUMNS}, \
         CASE WHEN octet_length(prose)>? THEN substr(prose,1,?) ELSE prose END AS prose \
         FROM journal_connector_replies \
         WHERE account=? AND (? IS NULL OR delivery_id>?) AND outcome IS NOT NULL AND sent_at IS NULL \
         ORDER BY delivery_id LIMIT ?"
    );
    let mut stmt = conn.prepare_cached(&sql)?;
    let rows = stmt
        .query_map(
            params![
                JOURNAL_CONNECTOR_REPLY_PROSE_BYTES,
                JOURNAL_CONNECTOR_REPLY_PROSE_BYTES + 1,
                account,
                after,
                after,
                limit
            ],
            reply_row_of,
        )?
        .collect::<Result<Vec<_>, _>>()?;
    collect_ok(rows)
}

fn collect_ok(rows: Vec<Result<Value, ReadError>>) -> Result<Vec<Value>, ReadError> {
    rows.into_iter().collect()
}

fn reply_row_of(row: &Row<'_>) -> rusqlite::Result<Result<Value, ReadError>> {
    let outcome_raw = opt_str(row, "outcome")?;
    let outcome = outcome_raw
        .as_deref()
        .and_then(|o| OUTCOMES.iter().copied().find(|&known| known == o));

    let mut obj = Map::new();
    obj.insert(
        "account".into(),
        Value::String(req_col_str(row, "account")?),
    );
    obj.insert(
        "deliveryId".into(),
        Value::String(req_col_str(row, "delivery_id")?),
    );
    let mut conv = Map::new();
    conv.insert("source".into(), Value::String(req_col_str(row, "source")?));
    conv.insert(
        "externalId".into(),
        Value::String(req_col_str(row, "external_id")?),
    );
    obj.insert("conversation".into(), Value::Object(conv));
    obj.insert(
        "sessionId".into(),
        Value::String(req_col_str(row, "session_id")?),
    );
    obj.insert("epoch".into(), Value::String(req_col_str(row, "epoch")?));
    obj.insert(
        "messageId".into(),
        Value::String(req_col_str(row, "message_id")?),
    );
    obj.insert(
        "queued".into(),
        Value::Bool(opt_i64(row, "queued")? == Some(1)),
    );

    if let Some(cut_turn_id) = opt_str(row, "cut_turn_id")? {
        let cut_kind = match opt_str(row, "cut_kind")?.as_deref() {
            Some("usage_limit") => "usage_limit",
            _ => "restart",
        };
        let mut cut = Map::new();
        cut.insert("turnId".into(), Value::String(cut_turn_id));
        cut.insert("kind".into(), Value::String(cut_kind.to_string()));
        obj.insert("cut".into(), Value::Object(cut));
    }

    if let Some(claim) = opt_str(row, "claim_message_id")? {
        obj.insert("claimMessageId".into(), Value::String(claim));
    }
    if opt_str(row, "quiet_rule")?.as_deref() == Some("trailing") {
        obj.insert("quietRule".into(), Value::String("trailing".to_string()));
    }
    if opt_i64(row, "empty_retried")? == Some(1) {
        obj.insert("emptyRetried".into(), Value::Bool(true));
    }

    let failure_json = opt_str(row, "failure_json")?;
    if outcome.is_none() {
        if let Some(fj) = failure_json {
            let parsed: Value = match serde_json::from_str(&fj) {
                Ok(val) => val,
                Err(err) => return Ok(Err(ReadError::Message(err.to_string()))),
            };
            obj.insert("cutFailure".into(), parsed);
        }
    } else if let Some(out) = outcome {
        let mut fill = Map::new();
        fill.insert("outcome".into(), Value::String(out.to_string()));
        fill.insert(
            "answerDeliveryId".into(),
            Value::String(req_col_str(row, "answer_delivery_id")?),
        );
        if let Some(turn_item_id) = opt_str(row, "turn_item_id")? {
            fill.insert("turnItemId".into(), Value::String(turn_item_id));
        }
        if let Some(prose) = opt_str(row, "prose")? {
            fill.insert("prose".into(), Value::String(prose));
        }
        if let Some(fj) = failure_json {
            let parsed: Value = match serde_json::from_str(&fj) {
                Ok(val) => val,
                Err(err) => return Ok(Err(ReadError::Message(err.to_string()))),
            };
            fill.insert("failure".into(), parsed);
        }
        if let Some(lj) = opt_str(row, "links_json")? {
            let parsed: Value = match serde_json::from_str(&lj) {
                Ok(val) => val,
                Err(err) => return Ok(Err(ReadError::Message(err.to_string()))),
            };
            fill.insert("links".into(), parsed);
        }
        if let Some(took_ms) = opt_num(row, "took_ms")? {
            fill.insert("tookMs".into(), Value::Number(took_ms));
        }
        if let Some(turn_started_at) = opt_num(row, "turn_started_at")? {
            fill.insert("turnStartedAt".into(), Value::Number(turn_started_at));
        }
        if out == "no_answer" && opt_i64(row, "tools_ran")? == Some(1) {
            fill.insert("toolsRan".into(), Value::Bool(true));
        }
        fill.insert(
            "filledAt".into(),
            Value::Number(opt_num(row, "filled_at")?.unwrap_or_else(|| 0.into())),
        );
        obj.insert("fill".into(), Value::Object(fill));
    }

    Ok(Ok(Value::Object(obj)))
}

fn req_col_str(row: &Row<'_>, col: &str) -> rusqlite::Result<String> {
    match row.get_ref(col)? {
        ValueRef::Null => Ok("null".to_string()),
        other => Ok(value_to_string(other)),
    }
}

fn opt_str(row: &Row<'_>, col: &str) -> rusqlite::Result<Option<String>> {
    match row.get_ref(col) {
        Ok(ValueRef::Null) | Err(rusqlite::Error::InvalidColumnName(_)) => Ok(None),
        Ok(other) => Ok(Some(value_to_string(other))),
        Err(err) => Err(err),
    }
}

fn opt_i64(row: &Row<'_>, col: &str) -> rusqlite::Result<Option<i64>> {
    match row.get_ref(col) {
        Ok(ValueRef::Integer(i)) => Ok(Some(i)),
        Ok(ValueRef::Real(f)) => Ok(Some(f as i64)),
        Ok(ValueRef::Null) | Err(rusqlite::Error::InvalidColumnName(_)) => Ok(None),
        Ok(_) => Ok(None),
        Err(err) => Err(err),
    }
}

fn opt_num(row: &Row<'_>, col: &str) -> rusqlite::Result<Option<serde_json::Number>> {
    match row.get_ref(col) {
        Ok(ValueRef::Integer(i)) => Ok(Some(serde_json::Number::from(i))),
        Ok(ValueRef::Real(f)) => Ok(serde_json::Number::from_f64(f)),
        Ok(ValueRef::Null) | Err(rusqlite::Error::InvalidColumnName(_)) => Ok(None),
        Ok(_) => Ok(None),
        Err(err) => Err(err),
    }
}
