use crate::database_read::table_exists;
use rusqlite::{types::ValueRef, Connection, OptionalExtension};
use serde_json::{json, Map, Value};

pub fn read(conn: &Connection) -> rusqlite::Result<Value> {
    let snapshot = if table_exists(conn, "agent_session_records")? {
        let meta = |key: &str| {
            conn.query_row(
                "SELECT value FROM agent_session_store_meta WHERE key=?",
                [key],
                |row| {
                    Ok(match row.get_ref(0)? {
                        ValueRef::Text(text) => json!(String::from_utf8_lossy(text)),
                        _ => Value::Null,
                    })
                },
            )
            .optional()
        };
        json!({
            "records": rows(conn, "SELECT session_id,record_json FROM agent_session_records ORDER BY rowid")?,
            "operations": rows(conn, "SELECT operation_key,row_json FROM agent_session_operations ORDER BY rowid")?,
            "retired": rows(conn, "SELECT key_id AS keyId,retired_at AS retiredAt FROM agent_session_retired_claim_keys ORDER BY rowid")?,
            "tabs": rows(conn, "SELECT tab_id AS tabId,session_id AS sessionId FROM agent_session_tabs ORDER BY position")?,
            "tabsRecorded": meta("session_tabs_recorded")?.is_some(),
            "background": meta("background_sessions")?.unwrap_or_default(),
            "backgroundBackfilled": meta("background_sessions_backfilled")?.is_some()
        })
    } else {
        json!({
            "records": [], "operations": [], "retired": [], "tabs": [],
            "tabsRecorded": false, "background": null, "backgroundBackfilled": false
        })
    };
    Ok(json!({ "kind": "records-snapshot", "snapshot": snapshot }))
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
                    ValueRef::Text(text) => json!(String::from_utf8_lossy(text)),
                    ValueRef::Integer(number) => json!(number),
                    ValueRef::Real(number) => json!(number),
                    ValueRef::Blob(_) => json!({}),
                };
                object.insert(name.clone(), value);
            }
            Ok(Value::Object(object))
        })?
        .collect();
    result
}
