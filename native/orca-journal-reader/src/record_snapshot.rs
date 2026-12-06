use crate::database_read::table_exists;
use rusqlite::{types::ValueRef, Connection, OptionalExtension};
use serde_json::{json, Map, Value};

pub fn read(conn: &Connection) -> rusqlite::Result<Value> {
    let mut snapshot = json!({
        "records": [], "operations": [], "retired": [], "tabs": [],
        "tabsRecorded": false, "background": null, "backgroundBackfilled": false
    });
    if table_exists(conn, "agent_session_records")? {
        let meta = |key: &str| {
            conn.query_row(
                "SELECT value FROM agent_session_store_meta WHERE key=?",
                [key],
                |row| {
                    Ok(match row.get_ref(0)? {
                        ValueRef::Text(text) => {
                            Value::String(String::from_utf8_lossy(text).into_owned())
                        }
                        _ => Value::Null,
                    })
                },
            )
            .optional()
        };
        snapshot["records"] = Value::Array(rows(
            conn,
            "SELECT session_id,record_json FROM agent_session_records ORDER BY rowid",
        )?);
        snapshot["operations"] = Value::Array(rows(
            conn,
            "SELECT operation_key,row_json FROM agent_session_operations ORDER BY rowid",
        )?);
        snapshot["retired"] = Value::Array(rows(conn, "SELECT key_id AS keyId,retired_at AS retiredAt FROM agent_session_retired_claim_keys ORDER BY rowid")?);
        snapshot["tabs"] = Value::Array(rows(conn, "SELECT tab_id AS tabId,session_id AS sessionId FROM agent_session_tabs ORDER BY position")?);
        snapshot["tabsRecorded"] = json!(meta("session_tabs_recorded")?.is_some());
        snapshot["background"] = meta("background_sessions")?.unwrap_or_default();
        snapshot["backgroundBackfilled"] = json!(meta("background_sessions_backfilled")?.is_some());
    }
    let mut reply = json!({ "kind": "records-snapshot" });
    reply["snapshot"] = snapshot;
    Ok(reply)
}

fn rows(conn: &Connection, sql: &str) -> rusqlite::Result<Vec<Value>> {
    let mut statement = conn.prepare(sql)?;
    let names: Vec<_> = statement.column_names().map(str::to_owned).collect();
    let result = statement
        .query_map([], |row| {
            let mut object = Map::new();
            for (index, name) in names.iter().enumerate() {
                let value = match row.get_ref(index)? {
                    ValueRef::Null => Value::Null,
                    ValueRef::Text(text) => {
                        Value::String(String::from_utf8_lossy(text).into_owned())
                    }
                    ValueRef::Integer(number) => Value::from(number),
                    ValueRef::Real(number) => Value::from(number),
                    ValueRef::Blob(_) => json!({}),
                };
                object.insert(name.clone(), value);
            }
            Ok(Value::Object(object))
        })?
        .collect();
    result
}
