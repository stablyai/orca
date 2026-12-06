use crate::database_read::table_exists;
use rusqlite::{types::ValueRef, Connection, OptionalExtension};
use serde::{ser::SerializeMap, Serialize, Serializer};
use serde_json::{json, value::RawValue, Map, Value};

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    records: Vec<JsonRow>,
    operations: Vec<JsonRow>,
    retired: Vec<Value>,
    tabs: Vec<Value>,
    tabs_recorded: bool,
    background: Value,
    background_backfilled: bool,
}

#[derive(Serialize)]
#[serde(untagged)]
enum JsonCell {
    Decoded([Box<RawValue>; 1]),
    Stored(Value),
}

struct JsonRow {
    key_name: &'static str,
    json_name: &'static str,
    key: Value,
    json: JsonCell,
}

impl Serialize for JsonRow {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut row = serializer.serialize_map(Some(2))?;
        row.serialize_entry(self.key_name, &self.key)?;
        row.serialize_entry(self.json_name, &self.json)?;
        row.end()
    }
}

#[derive(Serialize)]
pub struct RecordReply {
    id: i64,
    #[serde(rename = "type")]
    reply_type: &'static str,
    result: RecordResult,
}

#[derive(Serialize)]
struct RecordResult {
    kind: &'static str,
    snapshot: Snapshot,
}

impl RecordReply {
    pub fn read(conn: &Connection, id: i64) -> rusqlite::Result<Self> {
        let tx = conn.unchecked_transaction()?;
        let snapshot = read_snapshot(&tx)?;
        tx.commit()?;
        Ok(Self {
            id,
            reply_type: "database",
            result: RecordResult {
                kind: "records-snapshot",
                snapshot,
            },
        })
    }
}

fn read_snapshot(conn: &Connection) -> rusqlite::Result<Snapshot> {
    if !table_exists(conn, "agent_session_records")? {
        return Ok(Snapshot::default());
    }
    let mut meta = conn.prepare_cached("SELECT value FROM agent_session_store_meta WHERE key=?")?;
    let mut read_meta = |key: &str| {
        meta.query_row([key], |row| {
            Ok(match row.get_ref(0)? {
                ValueRef::Text(text) => Value::String(String::from_utf8_lossy(text).into_owned()),
                _ => Value::Null,
            })
        })
        .optional()
    };
    Ok(Snapshot {
        records: json_rows(conn, "SELECT session_id,record_json FROM agent_session_records ORDER BY rowid", "session_id", "record_json")?,
        operations: json_rows(conn, "SELECT operation_key,row_json FROM agent_session_operations ORDER BY rowid", "operation_key", "row_json")?,
        retired: rows(conn, "SELECT key_id AS keyId,retired_at AS retiredAt FROM agent_session_retired_claim_keys ORDER BY rowid")?,
        tabs: rows(conn, "SELECT tab_id AS tabId,session_id AS sessionId FROM agent_session_tabs ORDER BY position")?,
        tabs_recorded: read_meta("session_tabs_recorded")?.is_some(),
        background: read_meta("background_sessions")?.unwrap_or_default(),
        background_backfilled: read_meta("background_sessions_backfilled")?.is_some(),
    })
}

fn json_rows(
    conn: &Connection,
    sql: &str,
    key_name: &'static str,
    json_name: &'static str,
) -> rusqlite::Result<Vec<JsonRow>> {
    let mut statement = conn.prepare(sql)?;
    let values = statement.query_map([], |row| {
        let value = row.get_ref(1)?;
        let json = match value {
            ValueRef::Text(text) if !text.contains(&b'\n') => {
                match serde_json::from_slice::<&RawValue>(text) {
                    Ok(raw) => JsonCell::Decoded([raw.to_owned()]),
                    Err(_) => JsonCell::Stored(column(value)),
                }
            }
            _ => JsonCell::Stored(column(value)),
        };
        Ok(JsonRow {
            key_name,
            json_name,
            key: column(row.get_ref(0)?),
            json,
        })
    })?;
    values.collect()
}

fn column(value: ValueRef<'_>) -> Value {
    match value {
        ValueRef::Null => Value::Null,
        ValueRef::Text(text) => Value::String(String::from_utf8_lossy(text).into_owned()),
        ValueRef::Integer(number) => Value::from(number),
        ValueRef::Real(number) => Value::from(number),
        ValueRef::Blob(_) => json!({}),
    }
}

fn rows(conn: &Connection, sql: &str) -> rusqlite::Result<Vec<Value>> {
    let mut statement = conn.prepare(sql)?;
    let names: Vec<_> = statement.column_names().map(str::to_owned).collect();
    let result = statement
        .query_map([], |row| {
            let mut object = Map::new();
            for (index, name) in names.iter().enumerate() {
                let value = column(row.get_ref(index)?);
                object.insert(name.clone(), value);
            }
            Ok(Value::Object(object))
        })?
        .collect();
    result
}
