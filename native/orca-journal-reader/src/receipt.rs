use crate::database_read::{req_str, table_exists};
use crate::ipc::ReadError;
use rusqlite::{params, types::ValueRef, Connection};
use serde_json::{json, Map, Value};

const SELECT_RECEIPT: &str = "SELECT session_id, caller_key, method, fingerprint, status, \
  result_json, rejection_json, accepted_at FROM agent_session_command_receipts";

const MAX_SAFE_INTEGER: i64 = (1_i64 << 53) - 1;

const REFUSAL_CODES: &[&str] = &[
    "structured_agent_session_unsupported",
    "agent_session_checkpoint_stale",
    "agent_session_conflict",
    "agent_session_ownership_unknown",
    "agent_session_operation_conflict",
    "agent_session_operation_expired",
    "agent_session_operation_capacity",
    "agent_session_operation_invalid",
    "agent_session_operation_unknown",
    "agent_session_item_revision_stale",
    "agent_session_already_resolved",
    "agent_session_identity_required",
    "agent_session_journal_unreadable",
    "execution_owner_reconciling",
    "agent_session_owner_restart_failed",
];

const REWIND_REASONS: &[&str] = &[
    "unsupported",
    "history-not-paginated",
    "busy",
    "stale-epoch",
    "invalid-target",
    "history-limit",
    "provider-refused",
    "proof-mismatch",
    "outcome-unknown",
    "checkpoint-unavailable",
    "workspace-busy",
    "git-index-locked",
    "file-restore-failed",
];

const TUI_AGENTS: &[&str] = &[
    "claude",
    "claude-agent-teams",
    "codebuddy",
    "openclaude",
    "codex",
    "devin",
    "ante",
    "trae",
    "muse",
    "dsh",
    "reasonix",
    "zcode",
    "autohand",
    "opencode",
    "opencode2",
    "mimo-code",
    "pi",
    "omp",
    "prime-agent",
    "qoder",
    "qoder-cn",
    "gemini",
    "antigravity",
    "aider",
    "goose",
    "amp",
    "kilo",
    "kiro",
    "crush",
    "aug",
    "cline",
    "codebuff",
    "freebuff",
    "command-code",
    "continue",
    "cursor",
    "droid",
    "kimi",
    "mistral-vibe",
    "qwen-code",
    "rovo",
    "hermes",
    "openclaw",
    "copilot",
    "grok",
    "jcode",
];

pub fn read_command_receipt(
    conn: &Connection,
    scope: &Value,
    operation_id_val: &Value,
) -> Result<Value, ReadError> {
    let operation_id = operation_id_val
        .as_str()
        .ok_or_else(|| ReadError::Message("missing string field `operationId`".to_string()))?;
    let unreadable = json!({
        "verdict": "unreadable",
        "scope": scope,
        "operationId": operation_id,
    });

    if !table_exists(conn, "agent_session_command_receipts")? {
        return Ok(unreadable);
    }

    let scope_kind = req_str(scope, "kind")?;
    let rows_res: rusqlite::Result<Vec<RawReceiptRow>> = match scope_kind {
        "caller" => {
            let caller_key = req_str(scope, "callerKey")?;
            let sql = format!("{SELECT_RECEIPT} WHERE caller_key = ? AND operation_id = ?");
            let mut stmt = conn.prepare_cached(&sql)?;
            let mapped = stmt
                .query_map(params![caller_key, operation_id], extract_raw_row)?
                .collect::<Result<Vec<_>, _>>();
            mapped
        }
        "global" => {
            let sql = format!("{SELECT_RECEIPT} WHERE operation_id = ? ORDER BY rowid");
            let mut stmt = conn.prepare_cached(&sql)?;
            let mapped = stmt
                .query_map([operation_id], extract_raw_row)?
                .collect::<Result<Vec<_>, _>>();
            mapped
        }
        _ => return Err(ReadError::Message("invalid receipt scope".to_string())),
    };

    let rows = match rows_res {
        Ok(rows) => rows,
        Err(err) if is_no_such_col_or_table(&err) => return Ok(unreadable),
        Err(err) => return Err(err.into()),
    };

    let mut receipts = Vec::new();
    for row in rows {
        let Some(valid) = validate_receipt_row(operation_id, &row) else {
            return Ok(unreadable);
        };
        receipts.push(valid);
    }

    if let Some(first) = receipts.into_iter().next() {
        Ok(json!({ "verdict": "readable", "receipt": first }))
    } else {
        Ok(json!({ "verdict": "absent" }))
    }
}

struct RawReceiptRow {
    session_id: Value,
    caller_key: Value,
    method: Value,
    fingerprint: Value,
    status: Value,
    result_json: Value,
    rejection_json: Value,
    accepted_at: Value,
}

fn extract_raw_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RawReceiptRow> {
    Ok(RawReceiptRow {
        session_id: ref_to_json(row.get_ref(0)?),
        caller_key: ref_to_json(row.get_ref(1)?),
        method: ref_to_json(row.get_ref(2)?),
        fingerprint: ref_to_json(row.get_ref(3)?),
        status: ref_to_json(row.get_ref(4)?),
        result_json: ref_to_json(row.get_ref(5)?),
        rejection_json: ref_to_json(row.get_ref(6)?),
        accepted_at: ref_to_json(row.get_ref(7)?),
    })
}

fn ref_to_json(val: ValueRef<'_>) -> Value {
    match val {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => Value::Number(i.into()),
        ValueRef::Real(f) => serde_json::Number::from_f64(f)
            .map(Value::Number)
            .unwrap_or(Value::Null),
        ValueRef::Text(bytes) => Value::String(String::from_utf8_lossy(bytes).into_owned()),
        ValueRef::Blob(_) => Value::Null,
    }
}

fn is_no_such_col_or_table(err: &rusqlite::Error) -> bool {
    let msg = err.to_string();
    msg.contains("no such column:") || msg.contains("no such table:")
}

fn non_empty_str(val: &Value) -> Option<&str> {
    val.as_str().filter(|s| !s.is_empty())
}

fn non_neg_int(val: &Value) -> Option<i64> {
    val.as_i64()
        .filter(|&i| (0..=MAX_SAFE_INTEGER).contains(&i))
}

fn pos_int(val: &Value) -> Option<i64> {
    val.as_i64()
        .filter(|&i| (1..=MAX_SAFE_INTEGER).contains(&i))
}

fn validate_receipt_row(operation_id: &str, row: &RawReceiptRow) -> Option<Value> {
    if operation_id.is_empty() {
        return None;
    }
    let session_id = non_empty_str(&row.session_id)?;
    let caller_key = non_empty_str(&row.caller_key)?;
    let method = non_empty_str(&row.method)?;
    let fingerprint = non_empty_str(&row.fingerprint)?;
    let status = row.status.as_str()?;
    let accepted_at = non_neg_int(&row.accepted_at)?;

    match status {
        "accepted" => {
            if !row.rejection_json.is_null() {
                return None;
            }
            let result_text = row.result_json.as_str()?;
            let result_val: Value = serde_json::from_str(result_text).ok()?;
            let validated_result = validate_result(&result_val)?;
            Some(json!({
                "operationId": operation_id,
                "sessionId": session_id,
                "callerKey": caller_key,
                "method": method,
                "fingerprint": fingerprint,
                "status": "accepted",
                "acceptedAt": accepted_at,
                "result": validated_result,
            }))
        }
        "rejected" => {
            if !row.result_json.is_null() {
                return None;
            }
            let rejection_text = row.rejection_json.as_str()?;
            let rejection_val: Value = serde_json::from_str(rejection_text).ok()?;
            let validated_rejection = validate_rejection(&rejection_val)?;
            Some(json!({
                "operationId": operation_id,
                "sessionId": session_id,
                "callerKey": caller_key,
                "method": method,
                "fingerprint": fingerprint,
                "status": "rejected",
                "acceptedAt": accepted_at,
                "rejection": validated_rejection,
            }))
        }
        _ => None,
    }
}

fn validate_result(val: &Value) -> Option<Value> {
    let obj = val.as_object()?;
    let kind = obj.get("kind")?.as_str()?;
    match kind {
        "journal-row" => {
            if obj.len() != 3 {
                return None;
            }
            let epoch = non_empty_str(obj.get("epoch")?)?;
            let sequence = pos_int(obj.get("sequence")?)?;
            Some(json!({ "kind": "journal-row", "epoch": epoch, "sequence": sequence }))
        }
        "queued-draft" => {
            if obj.len() != 2 {
                return None;
            }
            let message_id = non_empty_str(obj.get("messageId")?)?;
            Some(json!({ "kind": "queued-draft", "messageId": message_id }))
        }
        "prompt-answer" => {
            if obj.len() != 4 {
                return None;
            }
            let item_id = non_empty_str(obj.get("itemId")?)?;
            let revision = pos_int(obj.get("revision")?)?;
            let res_obj = obj.get("resolution")?.as_object()?;
            let expected_res_len = 4 + usize::from(res_obj.contains_key("answers"));
            if res_obj.len() != expected_res_len || res_obj.get("state")?.as_str()? != "resolved" {
                return None;
            }
            let selected = match res_obj.get("selectedOptionId")? {
                Value::Null => Value::Null,
                Value::String(s) => Value::String(s.clone()),
                _ => return None,
            };
            let resolved_by = match res_obj.get("resolvedBy")? {
                Value::Null => Value::Null,
                Value::String(s) => Value::String(s.clone()),
                _ => return None,
            };
            let resolved_at = match res_obj.get("resolvedAt")? {
                Value::Null => Value::Null,
                Value::Number(n) if n.as_f64().is_some_and(f64::is_finite) => {
                    Value::Number(n.clone())
                }
                _ => return None,
            };
            let mut res_out = Map::new();
            res_out.insert("state".into(), Value::String("resolved".into()));
            res_out.insert("selectedOptionId".into(), selected);
            if let Some(answers_val) = res_obj.get("answers") {
                let answers = answers_val.as_array()?;
                let mut answers_out = Vec::with_capacity(answers.len());
                for ans in answers {
                    let ans_obj = ans.as_object()?;
                    let expected_ans_len = 2
                        + usize::from(ans_obj.contains_key("other"))
                        + usize::from(ans_obj.contains_key("attachments"));
                    if ans_obj.len() != expected_ans_len {
                        return None;
                    }
                    let qid = ans_obj.get("questionId")?.as_str()?;
                    let oids = ans_obj.get("optionIds")?.as_array()?;
                    if !oids.iter().all(Value::is_string) {
                        return None;
                    }
                    let mut a = Map::new();
                    a.insert("questionId".into(), Value::String(qid.to_string()));
                    a.insert("optionIds".into(), Value::Array(oids.clone()));
                    if let Some(other) = ans_obj.get("other") {
                        a.insert("other".into(), Value::String(other.as_str()?.to_string()));
                    }
                    if let Some(atts) = ans_obj.get("attachments") {
                        let arr = atts.as_array()?;
                        if !arr.iter().all(Value::is_string) {
                            return None;
                        }
                        a.insert("attachments".into(), Value::Array(arr.clone()));
                    }
                    answers_out.push(Value::Object(a));
                }
                res_out.insert("answers".into(), Value::Array(answers_out));
            }
            res_out.insert("resolvedBy".into(), resolved_by);
            res_out.insert("resolvedAt".into(), resolved_at);
            Some(json!({
                "kind": "prompt-answer",
                "itemId": item_id,
                "revision": revision,
                "resolution": Value::Object(res_out),
            }))
        }
        "stop" => (obj.len() == 1).then(|| json!({ "kind": "stop" })),
        "no-op" => {
            if obj.len() != 2 {
                return None;
            }
            let out_obj = obj.get("outcome")?.as_object()?;
            let out_kind = out_obj.get("kind")?.as_str()?;
            let outcome = match out_kind {
                "cancel" => {
                    let has_turn = out_obj.contains_key("turnId");
                    if out_obj.len() != 2 + usize::from(has_turn)
                        || out_obj.get("cancelled")?.as_bool() != Some(false)
                    {
                        return None;
                    }
                    let mut out = Map::new();
                    out.insert("kind".into(), Value::String("cancel".into()));
                    out.insert("cancelled".into(), Value::Bool(false));
                    if let Some(tid) = out_obj.get("turnId") {
                        out.insert("turnId".into(), Value::String(tid.as_str()?.to_string()));
                    }
                    Value::Object(out)
                }
                "queue-resume" => {
                    if out_obj.len() != 2 || out_obj.get("resumed")?.as_bool() != Some(false) {
                        return None;
                    }
                    json!({ "kind": "queue-resume", "resumed": false })
                }
                "queue-move" => {
                    if out_obj.len() != 3 {
                        return None;
                    }
                    let mid = non_empty_str(out_obj.get("messageId")?)?;
                    if mid.chars().count() > 512 {
                        return None;
                    }
                    let st = out_obj.get("status")?.as_str()?;
                    if !matches!(st, "moved" | "unchanged" | "gone" | "stale") {
                        return None;
                    }
                    json!({ "kind": "queue-move", "messageId": mid, "status": st })
                }
                "queue-delete" => {
                    if out_obj.len() != 3 {
                        return None;
                    }
                    let mid = non_empty_str(out_obj.get("messageId")?)?;
                    let disp = out_obj.get("disposition")?.as_str()?;
                    if !matches!(disp, "dispatched" | "withdrawn" | "missing") {
                        return None;
                    }
                    json!({ "kind": "queue-delete", "messageId": mid, "disposition": disp })
                }
                _ => return None,
            };
            Some(json!({ "kind": "no-op", "outcome": outcome }))
        }
        _ => None,
    }
}

fn validate_rejection(val: &Value) -> Option<Value> {
    let obj = val.as_object()?;
    let has_message = obj.contains_key("message");
    if obj.len() != 1 + usize::from(has_message) {
        return None;
    }
    let raw_ref = obj.get("reference")?;
    let parsed_ref = read_refusal_reference(raw_ref)?;
    if &parsed_ref != raw_ref {
        return None;
    }
    let mut out = Map::new();
    out.insert("reference".into(), parsed_ref);
    if let Some(msg) = obj.get("message") {
        out.insert("message".into(), Value::String(msg.as_str()?.to_string()));
    }
    Some(Value::Object(out))
}

fn read_refusal_reference(val: &Value) -> Option<Value> {
    let obj = val.as_object()?;
    let code = obj.get("code")?.as_str()?;
    if !REFUSAL_CODES.contains(&code) {
        return None;
    }
    let mut out = Map::new();
    out.insert("code".into(), Value::String(code.to_string()));
    if let Some(raw_details) = obj.get("details") {
        if let Some(details) = read_refusal_details(code, raw_details) {
            out.insert("details".into(), details);
        }
    }
    Some(Value::Object(out))
}

fn read_refusal_details(code: &str, val: &Value) -> Option<Value> {
    let obj = val.as_object()?;
    let mut out = Map::new();

    if let Some(reason) = obj.get("reason").and_then(Value::as_str) {
        if is_refusal_reason(code, reason) {
            out.insert("reason".into(), Value::String(reason.to_string()));
        }
    }

    // Legacy refusal facts listed for code + ownerVerdict
    match code {
        "agent_session_operation_invalid" | "agent_session_operation_unknown" => {
            if let Some(rr) = obj.get("rewindReason").and_then(Value::as_str) {
                if REWIND_REASONS.contains(&rr) {
                    out.insert("rewindReason".into(), Value::String(rr.to_string()));
                }
            }
        }
        "agent_session_checkpoint_stale" => {
            if let Some(cf) = obj.get("currentFence").and_then(safe_int) {
                out.insert("currentFence".into(), Value::Number(cf.into()));
            }
        }
        "agent_session_item_revision_stale" | "agent_session_already_resolved" => {
            if let Some(cr) = obj.get("currentRevision").and_then(safe_int) {
                out.insert("currentRevision".into(), Value::Number(cr.into()));
            }
            if let Some(res) = obj.get("resolution") {
                if is_resolution(res) {
                    out.insert("resolution".into(), res.clone());
                }
            }
        }
        _ => {}
    }
    if let Some(ov) = obj.get("ownerVerdict").and_then(Value::as_str) {
        if matches!(ov, "live" | "unverifiable" | "exited") {
            out.insert("ownerVerdict".into(), Value::String(ov.to_string()));
        }
    }

    if (code == "agent_session_conflict" || code == "agent_session_ownership_unknown")
        && obj.get("reason").and_then(Value::as_str) == Some("conversationHeldElsewhere")
    {
        if let Some(owner) = obj.get("owner").and_then(Value::as_object) {
            if let (Some(sid), Some(wid)) = (
                owner.get("sessionId").and_then(Value::as_str),
                owner.get("workspaceId").and_then(Value::as_str),
            ) {
                if !sid.trim().is_empty() && !wid.trim().is_empty() {
                    out.insert(
                        "owner".into(),
                        json!({ "sessionId": sid, "workspaceId": wid }),
                    );
                }
            }
        }
    }

    if code == "agent_session_operation_invalid"
        && obj.get("reason").and_then(Value::as_str) == Some("notSignedIn")
    {
        if let Some(acc) = obj.get("account").and_then(Value::as_str) {
            if matches!(acc, "managed" | "system") {
                out.insert("account".into(), Value::String(acc.to_string()));
            }
        }
    }

    if code == "agent_session_operation_invalid" {
        if let Some(ap) = obj.get("argumentProblem").and_then(read_argument_problem) {
            out.insert("argumentProblem".into(), ap);
        }
        if obj.get("reason").and_then(Value::as_str) == Some("stopFailed") {
            if let Some(agent) = obj.get("agent").and_then(Value::as_str) {
                if TUI_AGENTS.contains(&agent) {
                    out.insert("agent".into(), Value::String(agent.to_string()));
                }
            }
        }
    }

    if code == "agent_session_operation_invalid" || code == "structured_agent_session_unsupported" {
        if let Some(ai) = obj
            .get("agentInstallation")
            .and_then(read_agent_cli_installation_problem)
        {
            out.insert("agentInstallation".into(), ai);
        }
    }

    if code == "agent_session_operation_invalid" {
        if let Some(ci) = obj
            .get("codexInstallation")
            .and_then(read_codex_installation_problem)
        {
            out.insert("codexInstallation".into(), ci);
        }
        if obj.get("reason").and_then(Value::as_str) == Some("attachmentExpired") {
            if let Some(ea) = obj
                .get("expiredAttachments")
                .and_then(read_expired_attachments)
            {
                out.insert("expiredAttachments".into(), ea);
            }
        }
    }

    if code == "agent_session_identity_required"
        && obj.get("reason").and_then(Value::as_str) == Some("transcriptUnreadable")
        && obj.get("otherFolder").and_then(Value::as_bool) == Some(true)
    {
        out.insert("otherFolder".into(), Value::Bool(true));
    }

    (!out.is_empty()).then_some(Value::Object(out))
}

fn safe_int(val: &Value) -> Option<i64> {
    val.as_i64()
        .filter(|&i| (-MAX_SAFE_INTEGER..=MAX_SAFE_INTEGER).contains(&i))
}

fn is_refusal_reason(code: &str, reason: &str) -> bool {
    match code {
        "agent_session_operation_invalid" => matches!(
            reason,
            "requestMalformed"
                | "operationIdInvalid"
                | "messageIdReused"
                | "operationRefusedEarlier"
                | "journalWriteFailed"
                | "stopFailed"
                | "cancelNotSaved"
                | "attachmentExpired"
                | "conversationCleared"
                | "clearUnconfirmed"
                | "conversationCommandUnconfirmed"
                | "conversationCommandInFlight"
                | "handoffInFlight"
                | "turnActive"
                | "continuationSuperseded"
                | "promptPending"
                | "backgroundTasksRunning"
                | "messagesUnsettled"
                | "queueTooLarge"
                | "rewindRefused"
                | "rewindUnconfirmed"
                | "promptGone"
                | "promptOwnerEnded"
                | "optionRejected"
                | "pickDropsApprovals"
                | "providerStarting"
                | "goalsUnsupported"
                | "goalsDisabled"
                | "providerRejected"
                | "providerStartFailed"
                | "savedConversationMissing"
                | "claudeBackgroundSessionOwned"
                | "notSignedIn"
                | "cliMissing"
                | "historyTooLarge"
                | "managedAccountEnvOverride"
                | "accountSwitchInProgress"
                | "managedAccountUnsupported"
                | "launchFolderMissing"
                | "historyInOtherAccount"
                | "claudeAccountFolderMissing"
                | "claudeAccountSetupFailed"
                | "codexSystemHomeMissing"
                | "agentCommandNotRunnable"
                | "runtimeNotInstalled"
                | "autoPermissionUnavailable"
                | "fullAccessAsRoot"
                | "botToolsNeedStatusHooks"
                | "botToolsGatewayOutdated"
                | "launchPreparationFailed"
                | "conversationOpenInTerminal"
                | "conversationOpenElsewhere"
                | "attachFailed"
        ),
        "agent_session_ownership_unknown" => matches!(
            reason,
            "sessionNotAttached"
                | "noLiveOwner"
                | "ownerUnproven"
                | "claimConflicted"
                | "recordMissing"
                | "replaySuperseded"
                | "leaseMoved"
                | "spawnIdentityMismatch"
                | "notResumable"
                | "noProviderChild"
                | "conversationHeldElsewhere"
                | "previousExitUnverifiable"
        ),
        "agent_session_conflict" => matches!(
            reason,
            "chatStarting"
                | "ownerUnproven"
                | "claimConflicted"
                | "ownerAlive"
                | "identityMismatch"
                | "sessionExists"
                | "conversationHeldElsewhere"
                | "tabIdTaken"
        ),
        "execution_owner_reconciling" => matches!(
            reason,
            "hostReconciling" | "recordUnreadable" | "mailOwnerUnconfirmed"
        ),
        "agent_session_checkpoint_stale" => {
            matches!(reason, "fenceStale" | "leaseMoved" | "recordMissing")
        }
        "agent_session_identity_required" => matches!(
            reason,
            "recordMissing" | "transcriptNotFound" | "transcriptUnreadable"
        ),
        "agent_session_operation_conflict" => matches!(
            reason,
            "fingerprintMismatch" | "operationIdReused" | "handoffInFlight"
        ),
        "agent_session_operation_expired" => reason == "operationExpired",
        "agent_session_operation_capacity" => reason == "operationCapacity",
        "agent_session_operation_unknown" => matches!(
            reason,
            "outcomeUnknown" | "resultLost" | "rewindUnconfirmed" | "tabUnconfirmed"
        ),
        "agent_session_item_revision_stale" => reason == "promptMoved",
        "agent_session_already_resolved" => reason == "promptAlreadyResolved",
        "agent_session_journal_unreadable" => matches!(
            reason,
            "journalCorrupt"
                | "journalUnavailable"
                | "journalStorageFull"
                | "journalWrittenByNewerOrca"
        ),
        "structured_agent_session_unsupported" => matches!(
            reason,
            "clientCapabilityMissing" | "hostDisabled" | "hostUnsupported"
        ),
        _ => false,
    }
}

fn read_argument_problem(val: &Value) -> Option<Value> {
    let obj = val.as_object()?;
    let agent = obj.get("agent")?.as_str()?;
    let problem = obj.get("problem")?.as_str()?;
    let option = obj.get("option")?.as_str()?;
    if !matches!(agent, "Codex" | "Claude" | "Antigravity" | "Copilot") {
        return None;
    }
    if !matches!(
        problem,
        "unsupportedOption" | "missingValue" | "multipleValues" | "positionalPrompt"
    ) {
        return None;
    }
    let valid_opt = if problem == "positionalPrompt" {
        option == "prompt"
    } else {
        is_valid_cli_option(option)
    };
    valid_opt.then(|| json!({ "agent": agent, "option": option, "problem": problem }))
}

fn is_valid_cli_option(opt: &str) -> bool {
    if opt == "--?" {
        return true;
    }
    let bytes = opt.as_bytes();
    if bytes.len() == 2 && bytes[0] == b'-' && bytes[1].is_ascii_alphabetic() {
        return true;
    }
    if let Some(rest) = opt.strip_prefix("--") {
        let b = rest.as_bytes();
        return !b.is_empty()
            && b.len() <= 64
            && b[0].is_ascii_alphabetic()
            && b[1..]
                .iter()
                .all(|&c| c.is_ascii_alphanumeric() || c == b'-');
    }
    false
}

fn is_valid_app_version(val: &str) -> bool {
    let trimmed = val.trim();
    let stripped = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    let (core_and_pre, build) = match stripped.split_once('+') {
        Some((left, right)) => {
            if right.is_empty()
                || !right
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
            {
                return false;
            }
            (left, true)
        }
        None => (stripped, false),
    };
    let _ = build;
    let core = match core_and_pre.split_once('-') {
        Some((c, pre)) => {
            if pre.is_empty()
                || !pre
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
            {
                return false;
            }
            c
        }
        None => core_and_pre,
    };
    let mut parts = core.split('.');
    match (parts.next(), parts.next(), parts.next(), parts.next()) {
        (Some(a), Some(b), Some(c), None) => {
            !a.is_empty()
                && a.bytes().all(|x| x.is_ascii_digit())
                && !b.is_empty()
                && b.bytes().all(|x| x.is_ascii_digit())
                && !c.is_empty()
                && c.bytes().all(|x| x.is_ascii_digit())
        }
        _ => false,
    }
}

fn read_agent_cli_installation_problem(val: &Value) -> Option<Value> {
    let obj = val.as_object()?;
    let agent = obj.get("agent")?.as_str()?;
    if !TUI_AGENTS.contains(&agent) {
        return None;
    }
    let installed = obj.get("installedVersion")?.as_str()?;
    let minimum = obj.get("minimumVersion")?.as_str()?;
    if !is_valid_app_version(installed) || !is_valid_app_version(minimum) {
        return None;
    }
    Some(json!({
        "agent": agent,
        "installedVersion": installed,
        "minimumVersion": minimum,
    }))
}

fn read_codex_installation_problem(val: &Value) -> Option<Value> {
    let obj = val.as_object()?;
    let installed = obj.get("installedVersion")?;
    let installed_valid =
        installed.is_null() || installed.as_str().is_some_and(is_valid_app_version);
    if !installed_valid {
        return None;
    }
    let minimum = obj.get("minimumVersion")?.as_str()?;
    if !is_valid_app_version(minimum) {
        return None;
    }
    Some(json!({
        "installedVersion": installed.clone(),
        "minimumVersion": minimum,
    }))
}

fn read_expired_attachments(val: &Value) -> Option<Value> {
    let arr = val.as_array()?;
    let kept: Vec<Value> = arr
        .iter()
        .filter_map(|item| {
            let obj = item.as_object()?;
            let upload_id = non_empty_str(obj.get("uploadId")?)?;
            let name = non_empty_str(obj.get("name")?)?;
            Some(json!({ "uploadId": upload_id, "name": name }))
        })
        .take(32)
        .collect();
    (!kept.is_empty()).then_some(Value::Array(kept))
}

fn is_resolution(val: &Value) -> bool {
    let Some(obj) = val.as_object() else {
        return false;
    };
    let Some(state) = obj.get("state").and_then(Value::as_str) else {
        return false;
    };
    if state.is_empty() {
        return false;
    }
    let sel_ok = matches!(
        obj.get("selectedOptionId"),
        Some(Value::Null) | Some(Value::String(_))
    );
    let rb_ok = matches!(
        obj.get("resolvedBy"),
        Some(Value::Null) | Some(Value::String(_))
    );
    let ra_ok = matches!(
        obj.get("resolvedAt"),
        Some(Value::Null) | Some(Value::Number(_))
    );
    if !(sel_ok && rb_ok && ra_ok) {
        return false;
    }
    if let Some(answers) = obj.get("answers") {
        let Some(arr) = answers.as_array() else {
            return false;
        };
        for ans in arr {
            let Some(aobj) = ans.as_object() else {
                return false;
            };
            if !aobj.get("questionId").is_some_and(Value::is_string) {
                return false;
            }
            if !aobj
                .get("optionIds")
                .and_then(Value::as_array)
                .is_some_and(|oids| oids.iter().all(Value::is_string))
            {
                return false;
            }
            if let Some(other) = aobj.get("other") {
                if !other.is_string() {
                    return false;
                }
            }
            if let Some(atts) = aobj.get("attachments") {
                if !atts
                    .as_array()
                    .is_some_and(|a| a.iter().all(Value::is_string))
                {
                    return false;
                }
            }
        }
    }
    if let Some(fb) = obj.get("feedback") {
        if !fb.is_string() {
            return false;
        }
    }
    if let Some(rbd) = obj.get("resolvedByDevice") {
        let Some(rbd_obj) = rbd.as_object() else {
            return false;
        };
        match rbd_obj.get("kind").and_then(Value::as_str) {
            Some("current") => {}
            Some("named") => {
                if !rbd_obj.get("name").is_some_and(Value::is_string) {
                    return false;
                }
            }
            _ => return false,
        }
    }
    true
}
