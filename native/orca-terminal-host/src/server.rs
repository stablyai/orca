use crate::endpoint::{DaemonListener, DaemonStream, DaemonWriteHalf};
use crate::framing::{encode_stream_data, encode_stream_event, write_ndjson_line, StreamFraming};
use crate::process_inspect;
use crate::protocol::{
    CreateOrAttachPayload, DaemonEndpointIdentity, HelloMessage, HelloResponse, RpcEnvelope,
    RpcResponseErr, RpcResponseOk, BINARY_STREAM_FRAMING, NOTIFY_PREFIX, PROTOCOL_VERSION,
};
use crate::session::{PtySession, StreamEvent, StreamSink};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{self, BufRead, BufReader, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

struct StreamClient {
    framing: StreamFraming,
    writer: Mutex<DaemonWriteHalf>,
}

struct DaemonState {
    token: String,
    identity: DaemonEndpointIdentity,
    sessions: Mutex<HashMap<String, Arc<PtySession>>>,
    control_clients: Mutex<HashSet<String>>,
    stream_clients: Mutex<HashMap<String, Arc<StreamClient>>>,
    shutdown: AtomicBool,
}

impl DaemonState {
    fn broadcast(&self, event: StreamEvent) {
        let clients: Vec<(String, Arc<StreamClient>)> = self
            .stream_clients
            .lock()
            .map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
            .unwrap_or_default();
        if clients.is_empty() {
            return;
        }
        let mut dead = Vec::new();
        for (client_id, client) in clients {
            let encoded = match &event {
                StreamEvent::Data {
                    session_id,
                    data,
                    seq,
                    raw_length,
                } => encode_stream_data(client.framing, session_id, data, *seq, *raw_length),
                StreamEvent::Exit {
                    session_id,
                    code,
                    incarnation_id,
                } => {
                    let payload = json!({
                        "type": "event",
                        "event": "exit",
                        "sessionId": session_id,
                        "payload": {
                            "code": code,
                            "incarnationId": incarnation_id
                        }
                    });
                    encode_stream_event(client.framing, &payload)
                }
                StreamEvent::SessionBackgroundMarker {
                    session_id,
                    background,
                } => {
                    let payload = json!({
                        "type": "event",
                        "event": "sessionBackgroundMarker",
                        "sessionId": session_id,
                        "payload": {
                            "background": background
                        }
                    });
                    encode_stream_event(client.framing, &payload)
                }
            };
            let Ok(bytes) = encoded else {
                continue;
            };
            let write_ok = client
                .writer
                .lock()
                .ok()
                .is_some_and(|mut w| w.write_all(&bytes).is_ok() && w.flush().is_ok());
            if !write_ok {
                dead.push(client_id);
            }
        }
        if !dead.is_empty() {
            if let Ok(mut map) = self.stream_clients.lock() {
                for id in dead {
                    map.remove(&id);
                }
            }
        }
    }

    fn live_session_count(&self) -> usize {
        self.sessions
            .lock()
            .map(|m| m.values().filter(|s| s.is_alive()).count())
            .unwrap_or(0)
    }
}

pub fn run_server(
    listener: DaemonListener,
    token: String,
    identity: DaemonEndpointIdentity,
) -> io::Result<()> {
    listener.set_nonblocking(true)?;
    let state = Arc::new(DaemonState {
        token,
        identity,
        sessions: Mutex::new(HashMap::new()),
        control_clients: Mutex::new(HashSet::new()),
        stream_clients: Mutex::new(HashMap::new()),
        shutdown: AtomicBool::new(false),
    });

    while !state.shutdown.load(Ordering::Acquire) {
        match listener.accept() {
            Ok(stream) => {
                let state_ref = state.clone();
                let _ = thread::Builder::new()
                    .name("orca-daemon-conn".into())
                    .spawn(move || handle_connection(stream, state_ref));
            }
            Err(err) if err.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(15));
            }
            Err(_) => {
                thread::sleep(Duration::from_millis(25));
            }
        }
    }

    Ok(())
}

fn handle_connection(stream: DaemonStream, state: Arc<DaemonState>) {
    let Ok((read_half, mut writer)) = stream.into_split() else {
        return;
    };
    let mut reader = BufReader::new(read_half);
    let mut first_line = String::new();
    if reader.read_line(&mut first_line).is_err() || first_line.trim().is_empty() {
        return;
    }
    let hello = match serde_json::from_str::<HelloMessage>(first_line.trim()) {
        Ok(h) if h.msg_type == "hello" => h,
        _ => {
            let _ = write_ndjson_line(
                &mut writer,
                &HelloResponse {
                    msg_type: "hello",
                    ok: false,
                    error: Some("Invalid hello message".into()),
                    retryable: None,
                    daemon_identity: None,
                    stream_framing: None,
                    visible_projection_snapshots: None,
                },
            );
            return;
        }
    };

    if hello.version != PROTOCOL_VERSION {
        let _ = write_ndjson_line(
            &mut writer,
            &HelloResponse {
                msg_type: "hello",
                ok: false,
                error: Some(format!(
                    "Protocol version mismatch: expected {PROTOCOL_VERSION}, got {}",
                    hello.version
                )),
                retryable: None,
                daemon_identity: None,
                stream_framing: None,
                visible_projection_snapshots: None,
            },
        );
        return;
    }
    if hello.token != state.token {
        let _ = write_ndjson_line(
            &mut writer,
            &HelloResponse {
                msg_type: "hello",
                ok: false,
                error: Some("Invalid authentication token".into()),
                retryable: None,
                daemon_identity: None,
                stream_framing: None,
                visible_projection_snapshots: None,
            },
        );
        return;
    }

    match hello.role.as_str() {
        "stream" => {
            let has_control = state
                .control_clients
                .lock()
                .ok()
                .is_some_and(|set| set.contains(&hello.client_id));
            if !has_control {
                let _ = write_ndjson_line(
                    &mut writer,
                    &HelloResponse {
                        msg_type: "hello",
                        ok: false,
                        error: Some("Stream connection requires an authenticated control client".into()),
                        retryable: Some(true),
                        daemon_identity: None,
                        stream_framing: None,
                        visible_projection_snapshots: None,
                    },
                );
                return;
            }
            let use_binary = hello.stream_framing.as_deref() == Some(BINARY_STREAM_FRAMING);
            let framing = if use_binary {
                StreamFraming::BinaryV1
            } else {
                StreamFraming::Ndjson
            };
            let resp = HelloResponse {
                msg_type: "hello",
                ok: true,
                error: None,
                retryable: None,
                daemon_identity: Some(state.identity.clone()),
                stream_framing: if use_binary {
                    Some(BINARY_STREAM_FRAMING.to_string())
                } else {
                    None
                },
                visible_projection_snapshots: None,
            };
            if write_ndjson_line(&mut writer, &resp).is_err() {
                return;
            }
            let client = Arc::new(StreamClient {
                framing,
                writer: Mutex::new(writer),
            });
            if let Ok(mut map) = state.stream_clients.lock() {
                map.insert(hello.client_id.clone(), client.clone());
            }
            // Keep thread parked until peer closes the stream socket.
            let mut sink_buf = String::new();
            while reader.read_line(&mut sink_buf).unwrap_or(0) > 0 {
                sink_buf.clear();
            }
            if let Ok(mut map) = state.stream_clients.lock() {
                if map
                    .get(&hello.client_id)
                    .is_some_and(|cur| Arc::ptr_eq(cur, &client))
                {
                    map.remove(&hello.client_id);
                }
            }
        }
        "control" => {
            if let Ok(mut set) = state.control_clients.lock() {
                set.insert(hello.client_id.clone());
            }
            let resp = HelloResponse {
                msg_type: "hello",
                ok: true,
                error: None,
                retryable: None,
                daemon_identity: Some(state.identity.clone()),
                stream_framing: None,
                visible_projection_snapshots: Some(true),
            };
            if write_ndjson_line(&mut writer, &resp).is_err() {
                if let Ok(mut set) = state.control_clients.lock() {
                    set.remove(&hello.client_id);
                }
                return;
            }
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap_or(0) > 0 {
                let trimmed = line.trim();
                if !trimmed.is_empty() {
                    if let Ok(req) = serde_json::from_str::<RpcEnvelope>(trimmed) {
                        let is_notify = req.id.starts_with(NOTIFY_PREFIX);
                        let result = dispatch_rpc(&state, &req.req_type, &req.payload);
                        if !is_notify {
                            let write_res = match result {
                                Ok(payload) => write_ndjson_line(
                                    &mut writer,
                                    &RpcResponseOk {
                                        id: req.id,
                                        ok: true,
                                        payload,
                                    },
                                ),
                                Err(error) => write_ndjson_line(
                                    &mut writer,
                                    &RpcResponseErr {
                                        id: req.id,
                                        ok: false,
                                        error,
                                    },
                                ),
                            };
                            if write_res.is_err() {
                                break;
                            }
                        }
                    }
                }
                line.clear();
                if state.shutdown.load(Ordering::Acquire) {
                    break;
                }
            }
            if let Ok(mut set) = state.control_clients.lock() {
                set.remove(&hello.client_id);
            }
        }
        _ => {
            let _ = write_ndjson_line(
                &mut writer,
                &HelloResponse {
                    msg_type: "hello",
                    ok: false,
                    error: Some(format!("Unsupported role: {}", hello.role)),
                    retryable: None,
                    daemon_identity: None,
                    stream_framing: None,
                    visible_projection_snapshots: None,
                },
            );
        }
    }
}

fn dispatch_rpc(state: &Arc<DaemonState>, req_type: &str, payload: &Value) -> Result<Value, String> {
    match req_type {
        "ping" => Ok(json!({ "ok": true })),
        "systemResolverHealth" => Ok(json!({ "health": "healthy" })),
        "ptySpawnHealth" => Ok(json!({ "ok": true })),
        "asyncIoHealth" => Ok(json!({ "ok": true })),
        "fullDiskAccessStatus" => Ok(json!({ "status": "unknown" })),
        "createOrAttach" => {
            let req: CreateOrAttachPayload = serde_json::from_value(payload.clone())
                .map_err(|err| format!("invalid createOrAttach payload: {err}"))?;
            if let Ok(map) = state.sessions.lock() {
                if let Some(existing) = map.get(&req.session_id) {
                    if existing.is_alive() {
                        return Ok(existing.create_or_attach_payload(false));
                    }
                }
            }
            if req.attach_only == Some(true) {
                return Err(format!("Session {} not found", req.session_id));
            }
            let state_ref = state.clone();
            let sink: StreamSink = Arc::new(move |ev| state_ref.broadcast(ev));
            let session = PtySession::spawn(&req, sink)?;
            let out = session.create_or_attach_payload(true);
            if let Ok(mut map) = state.sessions.lock() {
                map.insert(req.session_id, session);
            }
            Ok(out)
        }
        "cancelCreateOrAttach" => Ok(json!({ "cancelled": false })),
        "write" => {
            let session = get_session(state, payload)?;
            let data = payload["data"]
                .as_str()
                .ok_or_else(|| "missing write data".to_string())?;
            session.write_raw(data.as_bytes())?;
            Ok(json!({ "ok": true }))
        }
        "resize" => {
            let session = get_session(state, payload)?;
            let cols = payload["cols"].as_u64().unwrap_or(80) as u16;
            let rows = payload["rows"].as_u64().unwrap_or(24) as u16;
            session.resize(cols, rows)?;
            Ok(json!({ "ok": true }))
        }
        "pausePty" => {
            if let Ok(session) = get_session(state, payload) {
                session.set_paused(true);
            }
            Ok(json!({ "ok": true }))
        }
        "resumePty" => {
            if let Ok(session) = get_session(state, payload) {
                session.set_paused(false);
            }
            Ok(json!({ "ok": true }))
        }
        "setSessionBackground" => {
            if let Ok(session) = get_session(state, payload) {
                let bg = payload["background"].as_bool().unwrap_or(false);
                if session.set_background(bg) {
                    state.broadcast(StreamEvent::SessionBackgroundMarker {
                        session_id: session.session_id.clone(),
                        background: bg,
                    });
                }
            }
            Ok(json!({ "ok": true }))
        }
        "kill" => {
            let session_id = payload["sessionId"]
                .as_str()
                .ok_or_else(|| "missing sessionId".to_string())?;
            let expected_inc = payload["expectedIncarnationId"].as_str();
            let removed = state.sessions.lock().ok().and_then(|mut m| {
                if let Some(exp) = expected_inc {
                    if m.get(session_id)
                        .is_some_and(|s| s.incarnation_id != exp)
                    {
                        return None;
                    }
                }
                m.remove(session_id)
            });
            if let Some(session) = removed {
                session.kill();
                Ok(json!({ "killed": true }))
            } else {
                Ok(json!({ "killed": false }))
            }
        }
        "signal" => {
            let session = get_session(state, payload)?;
            if let Some(sig) = payload["signal"].as_str() {
                session.send_signal(sig);
            }
            Ok(json!({ "ok": true }))
        }
        "detach" => Ok(json!({ "ok": true })),
        "listSessions" => {
            let sessions: Vec<_> = state
                .sessions
                .lock()
                .map(|m| m.values().map(|s| s.session_info()).collect())
                .unwrap_or_default();
            Ok(json!({ "sessions": sessions }))
        }
        "getCwd" => {
            let cwd = get_session(state, payload).ok().and_then(|s| s.cwd());
            Ok(json!({ "cwd": cwd }))
        }
        "getSize" => {
            let session = get_session(state, payload)?;
            let (cols, rows) = session.size();
            Ok(json!({ "cols": cols, "rows": rows }))
        }
        "getSnapshot" => {
            let visible_projection = payload["visibleProjection"].as_bool().unwrap_or(false);
            if visible_projection {
                let snap = get_session(state, payload)
                    .ok()
                    .map(|s| s.get_visible_projection_snapshot());
                Ok(json!({ "snapshot": snap }))
            } else {
                let snap = get_session(state, payload)
                    .ok()
                    .map(|s| s.get_snapshot());
                Ok(json!({ "snapshot": snap }))
            }
        }
        "takePendingOutput" => {
            let session = get_session(state, payload)?;
            let include_snapshot = payload["includeSnapshot"].as_bool().unwrap_or(false);
            let res = session.take_pending_output(include_snapshot);
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "clearScrollback" => {
            if let Ok(session) = get_session(state, payload) {
                session.clear_scrollback();
            }
            Ok(json!({ "ok": true }))
        }
        "resetInputModes" => {
            if let Ok(session) = get_session(state, payload) {
                session.reset_input_modes();
            }
            Ok(json!({ "ok": true }))
        }
        "reportFocusLost" | "requestRepaint" | "closeStartupQueryAuthority" => {
            if req_type == "requestRepaint" {
                if let Ok(session) = get_session(state, payload) {
                    session.send_signal("SIGWINCH");
                }
            }
            Ok(json!({ "ok": true }))
        }
        "setColorQueryReplyColors" => {
            let suppress = payload["suppressColorQueryReplies"].as_bool().unwrap_or(false);
            if let Ok(map) = state.sessions.lock() {
                for session in map.values() {
                    session.set_suppress_color_query_replies(suppress);
                }
            }
            Ok(json!({ "ok": true }))
        }
        "setLaunchNote" => {
            if let Ok(session) = get_session(state, payload) {
                let note = payload.get("note").cloned().filter(|v| !v.is_null());
                session.set_launch_note(note);
            }
            Ok(json!({ "ok": true }))
        }
        "getForegroundProcess" => {
            let name = get_session(state, payload)
                .ok()
                .and_then(|s| s.foreground_process_name());
            Ok(json!({ "processName": name }))
        }
        "confirmForegroundProcess" => {
            let expected = payload["processName"].as_str().unwrap_or("");
            let actual = get_session(state, payload)
                .ok()
                .and_then(|s| s.foreground_process_name());
            let confirmed = !expected.is_empty()
                && actual
                    .as_deref()
                    .is_some_and(|a| a.eq_ignore_ascii_case(expected));
            Ok(json!({ "confirmed": confirmed, "processName": actual }))
        }
        "confirmShellForeground" => {
            let actual = get_session(state, payload)
                .ok()
                .and_then(|s| s.foreground_process_name());
            let confirmed = actual
                .as_deref()
                .is_some_and(process_inspect::is_known_shell_name);
            Ok(json!({ "confirmed": confirmed, "processName": actual }))
        }
        "inspectProcess" => {
            let pid = payload["pid"].as_u64().map(|p| p as u32);
            let exists = pid.is_some_and(process_inspect::process_exists);
            let name = if exists {
                pid.and_then(process_inspect::process_name_for_pid)
            } else {
                None
            };
            Ok(json!({ "exists": exists, "processName": name }))
        }
        "shutdown" => {
            let kill_sessions = payload["killSessions"].as_bool().unwrap_or(false);
            if kill_sessions {
                if let Ok(mut map) = state.sessions.lock() {
                    for (_, session) in map.drain() {
                        session.kill();
                    }
                }
            }
            state.shutdown.store(true, Ordering::Release);
            Ok(json!({ "ok": true }))
        }
        "shutdownIfIdle" => {
            let retiring = state.live_session_count() == 0;
            if retiring {
                state.shutdown.store(true, Ordering::Release);
            }
            Ok(json!({ "retiring": retiring }))
        }
        other => Err(format!("Unsupported daemon request: {other}")),
    }
}

fn get_session(state: &DaemonState, payload: &Value) -> Result<Arc<PtySession>, String> {
    let session_id = payload["sessionId"]
        .as_str()
        .ok_or_else(|| "missing sessionId".to_string())?;
    state
        .sessions
        .lock()
        .ok()
        .and_then(|m| m.get(session_id).cloned())
        .ok_or_else(|| format!("Session {session_id} not found"))
}
