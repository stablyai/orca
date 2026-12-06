use crate::database_read::{req_i64, req_str};
use crate::ipc::ReadError;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

pub fn import_state(conn: &Connection, operation: &Value) -> Result<Value, ReadError> {
    let epoch = current_epoch(conn, req_str(operation, "sessionId")?)?;
    let state = if epoch.is_some() {
        "ready"
    } else {
        "converting"
    };
    Ok(json!({ "type": "import-state", "state": { "state": state, "epoch": epoch } }))
}

fn current_epoch(conn: &Connection, session: &str) -> rusqlite::Result<Option<String>> {
    conn.prepare_cached(
        "SELECT epoch FROM journal_chat_state WHERE session_id=? AND epoch IS NOT NULL",
    )?
    .query_row([session], |row| row.get(0))
    .optional()
}

pub fn read_point(conn: &Connection, request: &Value) -> Result<Value, ReadError> {
    let operation = &request["operation"];
    let kind = req_str(operation, "kind")?;
    if !matches!(
        kind,
        "has-items"
            | "has-recorded-item"
            | "canonical-item-id"
            | "canonical-item-ids"
            | "presentation-removed"
            | "provider-activity"
            | "latest-stop"
            | "turn-removed"
            | "saved-item-ids"
            | "submission"
            | "item-provenance"
            | "metadata"
            | "acceptance"
            | "context-floor"
            | "restart-progress"
            | "accepted-send-unopened"
            | "running-turn"
            | "provider-turn-in-namespace"
            | "item"
            | "item-detail"
            | "submission-body"
            | "items-by-kind"
            | "history-items"
            | "claude-history-prompts"
            | "context-usage"
            | "thread-goal-source"
            | "claude-snapshot"
            | "named-turn"
            | "message-options"
            | "latest-prompt"
            | "outgrown-child"
            | "history-source-items"
            | "saved-content"
            | "fork-boundary"
            | "fork-marker-group"
            | "projected-stop-notes"
            | "acp-history"
            | "acp-history-rows"
            | "acp-history-items"
            | "rewind-target"
            | "rewind-cut"
            | "continuation-context"
            | "continuation-excerpts"
            | "continuation-spill"
            | "restart-cut"
            | "conversation-outline"
            | "input-read"
            | "mail-observation"
            | "find-rows"
            | "find-texts"
            | "naming-prompt"
            | "automation-run"
            | "bot-memory-sources"
            | "automation-result-notes"
            | "operation-window"
            | "turn-attribution"
            | "prompt-item"
            | "latest-task-list"
            | "run-mentions"
            | "turn-ran-since"
            | "ended-turn-count"
            | "send-fingerprints"
            | "operation-sent"
            | "accepted-send-of-row"
            | "first-submitted-prompt"
            | "queue"
            | "generation"
            | "request-failure"
            | "running-request"
            | "work"
            | "observer"
            | "status-indicators"
            | "status-state"
            | "usage-limit-cut"
            | "usage-limit-cut-bounded"
            | "orca-stop-cut"
    ) {
        return Err(ReadError::Unsupported);
    }

    let session = req_str(request, "sessionId")?;
    let tx = conn.unchecked_transaction()?;
    let epoch = current_epoch(&tx, session)?
        .ok_or_else(|| ReadError::Message("chat needs conversion before reading".to_owned()))?;
    let result = Point {
        conn: &tx,
        session,
        epoch: &epoch,
    }
    .read(kind, operation)?;
    tx.commit()?;
    let mut reply = json!({ "type": "point" });
    reply["result"] = result;
    Ok(reply)
}

struct Point<'a> {
    conn: &'a Connection,
    session: &'a str,
    epoch: &'a str,
}

impl Point<'_> {
    fn context_epoch(&self) -> rusqlite::Result<String> {
        let boundary = self.conn.query_row(
            "SELECT context_boundary FROM journal_chat_state WHERE session_id=? AND epoch=?",
            [self.session, self.epoch],
            |row| row.get(0),
        )?;
        Ok(context_epoch(self.epoch, boundary))
    }

    fn canonical(&self, item: &str) -> rusqlite::Result<String> {
        self.conn
            .query_row(
                "SELECT item_id FROM journal_item_aliases
                 WHERE session_id=?1 AND epoch=?2 AND provider_item_id=?3",
                params![self.session, self.epoch, item],
                |row| row.get(0),
            )
            .optional()
            .map(|alias| alias.unwrap_or_else(|| item.to_owned()))
    }

    fn provider_turn_since(&self, fence: f64) -> rusqlite::Result<bool> {
        let mut statement = self.conn.prepare(
            "SELECT owner_fence,turn_id FROM journal_items INDEXED BY journal_items_kind
             WHERE session_id=? AND epoch=? AND hidden=0 AND kind='turn'
             ORDER BY ordinal DESC LIMIT 64",
        )?;
        let mut rows = statement.query([self.session, self.epoch])?;
        let mut count = 0;
        while let Some(row) = rows.next()? {
            count += 1;
            let turn_id = row.get::<_, Option<String>>(1)?;
            if !turn_id
                .as_deref()
                .is_some_and(|id| id.starts_with("compact:"))
            {
                return Ok(row.get::<_, f64>(0)? >= fence);
            }
        }
        Ok(count == 64)
    }

    fn read(&self, kind: &str, operation: &Value) -> Result<Value, ReadError> {
        let conn = self.conn;
        let prefix = [self.session, self.epoch];
        let item = || req_str(operation, "itemId");
        let result = match kind {
            "has-items" => {
                let present = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM journal_items
                     WHERE session_id=? AND epoch=? AND hidden=0)",
                    prefix,
                    |row| row.get::<_, bool>(0),
                )?;
                json!({ "kind": kind, "hasItems": present })
            }
            "has-recorded-item" | "presentation-removed" => {
                let removed = kind == "presentation-removed";
                let item = if removed {
                    self.canonical(item()?)?
                } else {
                    item()?.to_owned()
                };
                let present = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM journal_items
                     WHERE session_id=?1 AND epoch=?2 AND item_id=?3 AND (?4=0 OR hidden=1))
                     OR EXISTS(SELECT 1 FROM journal_item_tombstones
                     WHERE session_id=?1 AND epoch=?2 AND item_id=?3)",
                    params![self.session, self.epoch, item, removed],
                    |row| row.get::<_, bool>(0),
                )?;
                let field = if removed { "removed" } else { "recorded" };
                json!({ "kind": kind, (field): present })
            }
            "canonical-item-id" => json!({ "kind": kind, "itemId": self.canonical(item()?)? }),
            "canonical-item-ids" => {
                let ids = operation["itemIds"]
                    .as_array()
                    .ok_or_else(|| ReadError::Message("itemIds must be an array".into()))?;
                let mut items = Vec::with_capacity(ids.len());
                for id in ids {
                    let id = id
                        .as_str()
                        .ok_or_else(|| ReadError::Message("itemId must be a string".into()))?;
                    items.push(json!({ "itemId": id, "canonicalItemId": self.canonical(id)? }));
                }
                json!({ "kind": kind, "items": items })
            }
            "saved-item-ids" => {
                let mut statement = conn.prepare(
                    "SELECT item.item_id FROM json_each(?1) wanted CROSS JOIN journal_items item
                     WHERE item.session_id=?2 AND item.epoch=?3 AND item.item_id=wanted.value
                     AND item.hidden=0 ORDER BY wanted.key",
                )?;
                let items = statement
                    .query_map(
                        params![operation["itemIds"].to_string(), self.session, self.epoch],
                        |row| row.get::<_, String>(0),
                    )?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                json!({ "kind": kind, "itemIds": items })
            }
            "provider-activity" => {
                let fence = crate::database_read::req_i64(operation, "fence")?;
                let at = conn
                    .query_row(
                        "SELECT last_activity_at FROM journal_provider_activity
                     WHERE session_id=? AND epoch=? AND fence=?",
                        params![self.session, self.epoch, fence],
                        |row| row.get::<_, f64>(0),
                    )
                    .optional()?;
                match at {
                    Some(at) => json!({ "kind": kind, "at": at }),
                    None => json!({ "kind": kind }),
                }
            }
            "latest-stop" => {
                let stop = conn.query_row(
                    "SELECT queue_latest_stop_json FROM journal_chat_state WHERE session_id=? AND epoch=?",
                    prefix,
                    |row| row.get::<_, Option<String>>(0),
                )?;
                json!({ "kind": kind, "stop": parse_optional_json(stop)? })
            }
            "turn-removed" => {
                let removed = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM journal_removed_turns
                     WHERE session_id=? AND epoch=? AND turn_id=?)",
                    params![self.session, self.epoch, req_str(operation, "turnId")?],
                    |row| row.get::<_, bool>(0),
                )?;
                json!({ "kind": kind, "removed": removed })
            }
            "submission" => {
                let raw = conn
                    .query_row(
                        "SELECT payload_json FROM journal_submission_attempts
                     WHERE session_id=? AND epoch=? AND message_id=? AND current=1",
                        params![
                            self.session,
                            self.epoch,
                            req_str(operation, "clientMessageId")?
                        ],
                        |row| row.get::<_, String>(0),
                    )
                    .optional()?;
                match raw {
                    Some(raw) => {
                        json!({ "kind": kind, "submission": parse_optional_json(Some(raw))? })
                    }
                    None => json!({ "kind": kind }),
                }
            }
            "metadata" => {
                let (sequence, oldest, fence, at, boundary, origin, revision) = conn.query_row(
                    "SELECT last_sequence,retained_sequence,highest_fence,last_activity_at,
                     context_boundary,history_origin_json,queue_revision FROM journal_chat_state
                     WHERE session_id=? AND epoch=?",
                    prefix,
                    |row| {
                        Ok((
                            row.get::<_, i64>(0)?,
                            row.get::<_, i64>(1)?,
                            row.get::<_, i64>(2)?,
                            row.get::<_, f64>(3)?,
                            row.get::<_, i64>(4)?,
                            row.get::<_, Option<String>>(5)?,
                            row.get::<_, i64>(6)?,
                        ))
                    },
                )?;
                let waiting: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM journal_queue_cards INDEXED BY journal_queue_order
                     WHERE session_id=? AND epoch=? AND state IN ('waiting','returned') AND state='waiting'",
                    prefix, |row| row.get(0),
                )?;
                json!({
                    "kind": kind,
                    "cursor": { "epoch": context_epoch(self.epoch, boundary), "sequence": sequence },
                    "physicalCursor": { "epoch": self.epoch, "sequence": sequence },
                    "oldestSequence": oldest, "highestFence": fence,
                    "queueRevision": format!("{}:{revision}", self.epoch),
                    "queueWaitingCount": waiting, "lastActivityAt": at,
                    "historyOrigin": parse_optional_json(origin)?,
                })
            }
            "acceptance" => {
                let raw = conn.query_row(
                    "SELECT receipt.payload_json,head.context_boundary FROM journal_send_receipts receipt
                     JOIN journal_chat_state head ON head.session_id=receipt.session_id AND head.epoch=receipt.epoch
                     WHERE receipt.session_id=? AND receipt.epoch=? AND receipt.message_id=?",
                    params![self.session, self.epoch, req_str(operation, "clientMessageId")?],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
                ).optional()?;
                let receipt = match raw {
                    None => Value::Null,
                    Some((raw, boundary)) => {
                        let mut receipt = parse_optional_json(Some(raw))?;
                        let Some(cursor) = receipt.get_mut("cursor").and_then(Value::as_object_mut)
                        else {
                            return Err(ReadError::Unsupported);
                        };
                        cursor.insert("epoch".into(), json!(context_epoch(self.epoch, boundary)));
                        receipt
                    }
                };
                json!({ "kind": kind, "receipt": receipt })
            }
            "context-floor" => {
                let sequence = conn.query_row(
                    "SELECT sequence FROM journal_items INDEXED BY journal_items_context_clear
                     WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1 ORDER BY sequence DESC LIMIT 1",
                    prefix, |row| row.get::<_, i64>(0),
                ).optional()?;
                let floor = match sequence {
                    Some(sequence) => {
                        json!({ "epoch": self.context_epoch()?, "sequence": sequence })
                    }
                    None => Value::Null,
                };
                json!({ "kind": kind, "floor": floor })
            }
            "restart-progress" => {
                let epoch = self.context_epoch()?;
                let mut statement = conn.prepare(
                    "SELECT payload_json FROM journal_submission_attempts
                     WHERE session_id=? AND epoch=? AND current=1 AND accepted_sequence>?
                     ORDER BY accepted_sequence,ordinal",
                )?;
                let sequence = crate::database_read::req_i64(&operation["cursor"], "sequence")?;
                let mut rows = statement.query(params![self.session, self.epoch, sequence])?;
                let mut accepted_inputs = Vec::new();
                while let Some(row) = rows.next()? {
                    accepted_inputs.push(parse_optional_json(Some(row.get(0)?))?);
                }
                json!({ "kind": kind, "progress": { "epoch": epoch, "acceptedInputs": accepted_inputs } })
            }
            "accepted-send-unopened" => {
                let unopened: bool = conn.query_row(
                    "WITH latest AS (
                       SELECT item.item_id FROM journal_submission_attempts attempt JOIN journal_items item
                         ON item.session_id=attempt.session_id AND item.epoch=attempt.epoch AND item.item_id=attempt.item_id
                       WHERE attempt.session_id=?1 AND attempt.epoch=?2 AND attempt.current=1 AND attempt.dispatch_state='accepted'
                         AND item.hidden=0 AND item.root=1 AND (item.turn_scope_kind IS NULL OR item.turn_scope_kind<>'turn')
                       ORDER BY item.sequence DESC,attempt.ordinal DESC LIMIT 1
                     )
                     SELECT EXISTS(
                       SELECT 1 FROM latest WHERE NOT EXISTS(
                         SELECT 1 FROM journal_items item WHERE item.session_id=?1 AND item.epoch=?2
                           AND item.hidden=0 AND item.opener_item_id=latest.item_id
                         UNION ALL
                         SELECT 1 FROM journal_item_aliases alias JOIN journal_items item
                           ON item.session_id=alias.session_id AND item.epoch=alias.epoch
                           AND item.opener_item_id=alias.provider_item_id AND item.hidden=0
                         WHERE alias.session_id=?1 AND alias.epoch=?2
                           AND alias.item_id=latest.item_id AND alias.provider_item_id>''
                       )
                     )",
                    prefix, |row| row.get(0),
                )?;
                json!({ "kind": kind, "unopened": unopened })
            }
            "running-turn" => {
                let root_only = operation["root"].as_bool().unwrap_or(false);
                let raw = conn.query_row(
                    "SELECT payload_json FROM journal_items INDEXED BY journal_items_turn_marker
                     WHERE session_id=?1 AND epoch=?2 AND hidden=0 AND turn_marker=1
                     AND (?3=0 OR root=1 OR context_clear=1)
                     ORDER BY sequence DESC, ordinal DESC LIMIT 1",
                    params![self.session, self.epoch, root_only],
                    |row| row.get::<_, String>(0),
                ).optional()?;
                let item = parse_optional_json(raw)?;
                let body = &item["body"];
                let turn = match body["kind"].as_str() {
                    Some("turn") => body,
                    Some("status") => &body["turnLifecycle"],
                    _ => &Value::Null,
                };
                let running = if turn["state"] == "running" {
                    match turn.get("turnId") {
                        Some(id) => json!({ "item": item, "turnId": id }),
                        None => json!({ "item": item }),
                    }
                } else {
                    Value::Null
                };
                json!({ "kind": kind, "running": running })
            }
            "provider-turn-in-namespace" => {
                let namespace = req_str(operation, "namespace")?;
                let encoded = provider_key_part(namespace);
                let start = format!("p:{encoded}:");
                let end = format!("p:{encoded};");
                let named: bool = conn.query_row(
                    "SELECT EXISTS(
                       SELECT 1 FROM journal_items INDEXED BY journal_items_named_turn
                       WHERE session_id=?1 AND epoch=?2 AND hidden=0 AND turn_id IS NOT NULL AND turn_id>=?3 AND turn_id<?4
                       UNION ALL SELECT 1 FROM journal_items INDEXED BY journal_items_codex_turn
                       WHERE session_id=?1 AND epoch=?2 AND hidden=0 AND codex_thread_id=?5 AND codex_turn_id IS NOT NULL
                       UNION ALL SELECT 1 FROM journal_submission_attempts INDEXED BY journal_submission_codex_turn
                       WHERE session_id=?1 AND epoch=?2 AND current=1 AND dispatch_state='accepted' AND codex_thread_id=?5
                     )",
                    params![self.session, self.epoch, start, end, namespace],
                    |row| row.get(0),
                )?;
                let present = if !named {
                    match operation["sinceFence"].as_f64() {
                        Some(fence) => self.provider_turn_since(fence)?,
                        None => false,
                    }
                } else {
                    true
                };
                json!({ "kind": kind, "present": present })
            }
            "item-provenance" => {
                let item = item()?;
                let echo = conn
                    .query_row(
                        "SELECT echo_json FROM journal_item_aliases
                     WHERE session_id=? AND epoch=? AND provider_item_id=? AND echo_declared<>0",
                        params![self.session, self.epoch, item],
                        |row| row.get::<_, Option<String>>(0),
                    )
                    .optional()?;
                let owner = conn
                    .query_row(
                        "SELECT owner_fence,execution_owner FROM journal_items
                     WHERE session_id=? AND epoch=? AND item_id=?",
                        params![self.session, self.epoch, self.canonical(item)?],
                        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, Option<i64>>(1)?)),
                    )
                    .optional()?;
                let mut provenance = json!({});
                if let Some(echo) = echo {
                    provenance["echoOf"] = parse_optional_json(echo)?;
                }
                if let Some((fence, execution)) = owner {
                    provenance["ownerFence"] = json!(fence);
                    if let Some(execution) = execution {
                        provenance["executionOwner"] = json!(execution);
                    }
                }
                json!({ "kind": kind, "provenance": provenance })
            }
            "item" => {
                let item_id = req_str(operation, "itemId")?;
                crate::point_items::read_item(conn, self.session, self.epoch, item_id)?
            }
            "item-detail" => {
                let item_id = req_str(operation, "itemId")?;
                crate::point_items::read_item_detail(conn, self.session, self.epoch, item_id)?
            }
            "submission-body" => {
                let message_id = req_str(operation, "clientMessageId")?;
                let family = operation["family"].as_bool() == Some(true);
                crate::point_items::read_submission_body(
                    conn,
                    self.session,
                    self.epoch,
                    message_id,
                    family,
                )?
            }
            "items-by-kind" => {
                crate::point_items::read_items_by_kind(conn, self.session, self.epoch, operation)?
            }
            "history-items" => {
                crate::point_items::read_history_items(conn, self.session, self.epoch, operation)?
            }
            "claude-history-prompts" => crate::point_items::read_claude_history_prompts(
                conn,
                self.session,
                self.epoch,
                operation,
            )?,
            "context-usage" => {
                crate::point_items::read_context_usage(conn, self.session, self.epoch)?
            }
            "thread-goal-source" => {
                crate::point_items::read_thread_goal_source(conn, self.session, self.epoch)?
            }
            "claude-snapshot" => {
                crate::point_items::read_claude_snapshot(conn, self.session, self.epoch)?
            }
            "named-turn" => {
                let turn_id = req_str(operation, "turnId")?;
                crate::point_items::read_named_turn(conn, self.session, self.epoch, turn_id)?
            }
            "message-options" => {
                let client_message_id = req_str(operation, "clientMessageId")?;
                crate::point_items::read_message_options(
                    conn,
                    self.session,
                    self.epoch,
                    client_message_id,
                )?
            }
            "latest-prompt" => {
                crate::point_items::read_latest_prompt(conn, self.session, self.epoch)?
            }
            "outgrown-child" => crate::point_items::read_outgrown_child(
                conn,
                self.session,
                self.epoch,
                &operation["input"],
            )?,
            "history-source-items" => crate::point_items::read_history_source_items(
                conn,
                self.session,
                self.epoch,
                operation,
            )?,
            "saved-content" => {
                crate::point_items::read_saved_content(conn, self.session, self.epoch)?
            }
            "fork-boundary" => {
                crate::point_items::read_fork_boundary(conn, self.session, self.epoch, operation)?
            }
            "fork-marker-group" => crate::point_items::read_fork_marker_group(
                conn,
                self.session,
                self.epoch,
                operation,
            )?,
            "projected-stop-notes" => crate::point_items::read_projected_stop_notes(
                conn,
                self.session,
                self.epoch,
                operation,
            )?,
            "acp-history" => {
                crate::point_items::read_acp_history(conn, self.session, self.epoch, operation)?
            }
            "acp-history-rows" => crate::point_items::read_acp_history_rows(
                conn,
                self.session,
                self.epoch,
                operation,
            )?,
            "acp-history-items" => crate::point_items::read_acp_history_items(
                conn,
                self.session,
                self.epoch,
                operation,
            )?,
            "rewind-target" => {
                let item_id = req_str(operation, "itemId")?;
                crate::point_items::read_rewind_target(conn, self.session, self.epoch, item_id)?
            }
            "rewind-cut" => crate::point_items::read_rewind_cut(
                conn,
                self.session,
                self.epoch,
                &operation["target"],
            )?,
            "continuation-context" | "continuation-excerpts" | "continuation-spill" => {
                crate::point_continuation::read_continuation(
                    conn,
                    self.session,
                    self.epoch,
                    kind,
                    operation,
                )?
            }
            "restart-cut" => {
                crate::point_continuation::read_restart_cut(conn, self.session, self.epoch)?
            }
            "conversation-outline" => crate::point_outline::read_conversation_outline(
                conn,
                self.session,
                self.epoch,
                req_i64(operation, "budgetBytes")?,
            )?,
            "input-read" => crate::point_inputs::read_input(
                conn,
                self.session,
                self.epoch,
                &operation["operation"],
            )?,
            "queue" => {
                if operation["operation"]["kind"].as_str() == Some("eligible-input-card") {
                    crate::point_status_ctx::read_queue_eligible_input_card(
                        conn,
                        self.session,
                        self.epoch,
                        &operation["operation"],
                    )?
                } else {
                    crate::point_inputs::read_queue_basic(
                        conn,
                        self.session,
                        self.epoch,
                        &operation["operation"],
                    )?
                }
            }
            "mail-observation" => crate::point_inputs::read_mail_observation(
                conn,
                self.session,
                self.epoch,
                &operation["attempt"],
            )?,
            "find-rows"
            | "find-texts"
            | "naming-prompt"
            | "automation-run"
            | "bot-memory-sources"
            | "automation-result-notes"
            | "operation-window"
            | "turn-attribution"
            | "prompt-item"
            | "latest-task-list"
            | "run-mentions"
            | "turn-ran-since"
            | "ended-turn-count"
            | "send-fingerprints"
            | "operation-sent"
            | "accepted-send-of-row"
            | "first-submitted-prompt" => crate::point_consumers::read_consumer_or_find(
                conn,
                self.session,
                self.epoch,
                kind,
                operation,
            )?,
            "generation"
            | "request-failure"
            | "running-request"
            | "work"
            | "observer"
            | "status-indicators"
            | "status-state"
            | "usage-limit-cut"
            | "usage-limit-cut-bounded"
            | "orca-stop-cut" => crate::point_status_ctx::read_status_or_work(
                conn,
                self.session,
                self.epoch,
                kind,
                operation,
            )?,
            _ => return Err(ReadError::Unsupported),
        };
        Ok(result)
    }
}

fn provider_key_part(value: &str) -> String {
    use std::fmt::Write;
    let mut encoded = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            encoded.push(char::from(byte));
        } else {
            let _ = write!(&mut encoded, "%{byte:02X}");
        }
    }
    if encoded.len() > 256 {
        let digest = format!("{:x}", Sha256::digest(value));
        encoded.truncate(231);
        encoded.push('#');
        encoded.push_str(&digest[..24]);
    }
    encoded
}

fn context_epoch(epoch: &str, boundary: i64) -> String {
    if boundary <= 1 {
        return epoch.to_owned();
    }
    let input = json!([epoch, boundary]).to_string();
    format!("context-v1:{:x}", Sha256::digest(input))
}

fn parse_optional_json(raw: Option<String>) -> Result<Value, ReadError> {
    match raw {
        Some(raw) => serde_json::from_str(&raw).map_err(|_| ReadError::Unsupported),
        None => Ok(Value::Null),
    }
}
