#[cfg(unix)]
use crate::endpoint::{write_pid_record, write_secret_file};
use crate::endpoint::{DaemonListener, DaemonStream, DaemonStreamCloser, DaemonWriteHalf};
use crate::framing::{
    encode_stream_data, encode_stream_event, read_bounded_line, write_ndjson_line, StreamFraming,
    MAX_FRAME_BYTES, MAX_HELLO_LINE_BYTES,
};
use crate::process_inspect;
use crate::protocol::{
    AgentSessionEnsureRequest, CreateOrAttachPayload, DaemonEndpointIdentity, HelloMessage,
    HelloResponse, RpcEnvelope, RpcResponseErr, RpcResponseOk, BINARY_STREAM_FRAMING,
    MAX_TERMINAL_COLS, MAX_TERMINAL_ROWS, NOTIFY_PREFIX, PROTOCOL_VERSION,
};
use crate::session::{ExitCallback, PtySession, StreamEvent, StreamSink};
use crate::spawn_admission::{resolve_max_host_terminals, SpawnAdmissionController};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::io::{self, BufReader, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use uuid::Uuid;

const STREAM_CLIENT_QUEUE_CAP: usize = 512;
const STREAM_WRITE_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_EXITED_TOMBSTONES: usize = 1000;
#[cfg(unix)]
const REMOTE_FOREGROUND_TOMBSTONE_RETENTION: Duration = Duration::from_secs(2);
const MAX_HISTORY_SEED_BYTES: usize = 8 * 1024 * 1024;
const MAX_HISTORY_SEED_TRANSFERS: usize = 32;
const HISTORY_SEED_TRANSFER_TTL: Duration = Duration::from_secs(300);
#[cfg(target_os = "macos")]
const LOGIN_SESSION_WATCH_POLL_INTERVAL_SECS: u64 = 30;

struct StreamClient {
    stream_id: u64,
    framing: StreamFraming,
    tx: mpsc::SyncSender<Vec<u8>>,
    closer: Option<DaemonStreamCloser>,
}

impl StreamClient {
    fn close(&self) {
        if let Some(ref closer) = self.closer {
            closer.close();
        }
    }
}

struct SpawnGate {
    retiring: bool,
}

#[derive(Clone)]
struct ExitedTombstone {
    session_id: String,
    incarnation_id: String,
    #[cfg(unix)]
    exit_code: i32,
    #[cfg(unix)]
    expires_at: Instant,
}

struct HistorySeedTransfer {
    client_id: String,
    created_at: Instant,
    chunks: BTreeMap<usize, String>,
    next_index: usize,
    total_bytes: usize,
}

#[derive(Clone)]
struct AgentSessionOwnerRecord {
    claim: Value,
    surface: Value,
    generation: String,
    pty_id: String,
    incarnation_id: String,
}

struct DaemonState {
    token: String,
    identity: DaemonEndpointIdentity,
    #[cfg(unix)]
    authority_generation: String,
    #[cfg(unix)]
    observation_epoch: AtomicU64,
    sessions: Mutex<HashMap<String, Arc<PtySession>>>,
    /// Serializes session creation and idle retirement so createOrAttach and shutdownIfIdle cannot race.
    spawn_lock: Mutex<SpawnGate>,
    spawn_admission: SpawnAdmissionController,
    /// Active handover import connections staging/publishing PTYs; blocks shutdownIfIdle until released.
    in_flight_handover_imports: AtomicUsize,
    exited_tombstones: Mutex<VecDeque<ExitedTombstone>>,
    history_transfers: Mutex<HashMap<String, HistorySeedTransfer>>,
    /// Live agent session ownership claims keyed by (agent, identityDigest, worktreeScopeDigest).
    agent_session_owners: Mutex<HashMap<String, AgentSessionOwnerRecord>>,
    /// Maps client_id -> connection_id so an old closing connection cannot evict a reconnect.
    control_clients: Mutex<HashMap<String, u64>>,
    stream_clients: Mutex<HashMap<String, Arc<StreamClient>>>,
    next_conn_id: AtomicU64,
    #[cfg_attr(windows, allow(dead_code))]
    pending_listener: Mutex<Option<DaemonListener>>,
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
        let mut dead: Vec<(String, Arc<StreamClient>)> = Vec::new();
        for (client_id, client) in clients {
            let encoded = match &event {
                StreamEvent::Data {
                    session_id,
                    data,
                    seq,
                    utf16_len,
                } => encode_stream_data(client.framing, session_id, data, *seq, *utf16_len),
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
            // Non-blocking enqueue: a stalled stream client never blocks any PTY reader thread.
            if client.tx.try_send(bytes).is_err() {
                dead.push((client_id, client));
            }
        }
        if !dead.is_empty() {
            let mut evicted = Vec::new();
            if let Ok(mut map) = self.stream_clients.lock() {
                for (id, failed_client) in dead {
                    if map
                        .get(&id)
                        .is_some_and(|cur| Arc::ptr_eq(cur, &failed_client))
                    {
                        map.remove(&id);
                        evicted.push(failed_client);
                    }
                }
            }
            for client in evicted {
                client.close();
            }
        }
    }

    fn send_host_lost_exit(&self, session_id: &str) {
        let clients: Vec<Arc<StreamClient>> = self
            .stream_clients
            .lock()
            .map(|m| m.values().cloned().collect())
            .unwrap_or_default();
        let payload = json!({
            "type": "event",
            "event": "exit",
            "sessionId": session_id,
            "payload": {
                "code": -1,
                "cause": { "kind": "host_lost" }
            }
        });
        for client in clients {
            if let Ok(bytes) = encode_stream_event(client.framing, &payload) {
                let _ = client.tx.try_send(bytes);
            }
        }
    }

    #[cfg(unix)]
    fn next_observation_epoch(&self) -> u64 {
        self.observation_epoch.fetch_add(1, Ordering::Relaxed) + 1
    }

    #[cfg(unix)]
    fn is_current_session(&self, session_id: &str, session: &Arc<PtySession>) -> bool {
        self.sessions
            .lock()
            .ok()
            .is_some_and(|map| map.get(session_id).is_some_and(|cur| Arc::ptr_eq(cur, session)))
    }

    fn record_session_exited(
        &self,
        session_id: &str,
        incarnation_id: &str,
        #[cfg_attr(not(unix), allow(unused_variables))] exit_code: i32,
    ) {
        if let Ok(mut map) = self.sessions.lock() {
            if map
                .get(session_id)
                .is_some_and(|s| s.incarnation_id == incarnation_id)
            {
                map.remove(session_id);
            }
        }
        if let Ok(mut owners) = self.agent_session_owners.lock() {
            owners.retain(|_, rec| !(rec.pty_id == session_id && rec.incarnation_id == incarnation_id));
        }
        if let Ok(mut tombstones) = self.exited_tombstones.lock() {
            #[cfg(unix)]
            let now = Instant::now();
            #[cfg(unix)]
            tombstones.retain(|t| t.expires_at > now);
            while tombstones.len() >= MAX_EXITED_TOMBSTONES {
                tombstones.pop_front();
            }
            tombstones.push_back(ExitedTombstone {
                session_id: session_id.to_string(),
                incarnation_id: incarnation_id.to_string(),
                #[cfg(unix)]
                exit_code,
                #[cfg(unix)]
                expires_at: now + REMOTE_FOREGROUND_TOMBSTONE_RETENTION,
            });
        }
    }

    fn has_agent_owner_for_pty(&self, session_id: &str, incarnation_id: &str) -> bool {
        self.agent_session_owners
            .lock()
            .ok()
            .is_some_and(|owners| {
                owners
                    .values()
                    .any(|rec| rec.pty_id == session_id && rec.incarnation_id == incarnation_id)
            })
    }

    fn agent_owners_for_session(&self, session_id: &str, incarnation_id: &str) -> Vec<Value> {
        self.agent_session_owners
            .lock()
            .ok()
            .map(|owners| {
                owners
                    .values()
                    .filter(|rec| rec.pty_id == session_id && rec.incarnation_id == incarnation_id)
                    .map(agent_session_owner_binding)
                    .collect()
            })
            .unwrap_or_default()
    }

    #[cfg(unix)]
    fn find_exited_tombstone(
        &self,
        session_id: &str,
        expected_incarnation_id: &str,
    ) -> Option<ExitedTombstone> {
        let mut tombstones = self.exited_tombstones.lock().ok()?;
        let now = Instant::now();
        tombstones.retain(|t| t.expires_at > now);
        tombstones
            .iter()
            .rev()
            .find(|t| t.session_id == session_id && t.incarnation_id == expected_incarnation_id)
            .cloned()
    }

    #[cfg(not(unix))]
    fn has_exited_tombstone(&self, session_id: &str, incarnation_id: Option<&str>) -> bool {
        self.exited_tombstones.lock().ok().is_some_and(|q| {
            q.iter().any(|t| {
                t.session_id == session_id
                    && incarnation_id.is_none_or(|inc| t.incarnation_id == inc)
            })
        })
    }

    fn live_session_count(&self) -> usize {
        self.sessions
            .lock()
            .map(|m| m.values().filter(|s| s.is_alive()).count())
            .unwrap_or(0)
    }
}

pub fn run_server(
    #[allow(unused_mut)] mut listener: DaemonListener,
    token: String,
    identity: DaemonEndpointIdentity,
    login_session_watch: bool,
    spawn_admission_enforce: bool,
) -> io::Result<()> {
    let state = Arc::new(DaemonState {
        token,
        identity,
        #[cfg(unix)]
        authority_generation: Uuid::new_v4().to_string(),
        #[cfg(unix)]
        observation_epoch: AtomicU64::new(0),
        sessions: Mutex::new(HashMap::new()),
        spawn_lock: Mutex::new(SpawnGate { retiring: false }),
        spawn_admission: SpawnAdmissionController::new(
            spawn_admission_enforce,
            resolve_max_host_terminals(),
        ),
        in_flight_handover_imports: AtomicUsize::new(0),
        exited_tombstones: Mutex::new(VecDeque::new()),
        history_transfers: Mutex::new(HashMap::new()),
        agent_session_owners: Mutex::new(HashMap::new()),
        control_clients: Mutex::new(HashMap::new()),
        stream_clients: Mutex::new(HashMap::new()),
        next_conn_id: AtomicU64::new(1),
        pending_listener: Mutex::new(None),
        shutdown: AtomicBool::new(false),
    });

    spawn_login_session_watcher(&state, login_session_watch);

    #[cfg(windows)]
    {
        // Blocking accept() in a dedicated thread wakes immediately via the Windows kernel and
        // creates the replacement named-pipe instance with zero sleep gap so back-to-back clients
        // (probeSocket -> ensureConnected -> preserveDaemon) never hit a transient ENOENT.
        listener.set_nonblocking(false)?;
        let accept_state = Arc::clone(&state);
        let _ = thread::Builder::new()
            .name("orca-daemon-accept".into())
            .spawn(move || {
                while !accept_state.shutdown.load(Ordering::Acquire) {
                    match listener.accept() {
                        Ok(stream) => {
                            let state_ref = Arc::clone(&accept_state);
                            let _ = thread::Builder::new()
                                .name("orca-daemon-conn".into())
                                .spawn(move || handle_connection(stream, state_ref));
                        }
                        Err(_) => thread::sleep(Duration::from_millis(10)),
                    }
                }
            });
        while !state.shutdown.load(Ordering::Acquire) {
            thread::sleep(Duration::from_millis(25));
        }
    }

    #[cfg(not(windows))]
    {
        listener.set_nonblocking(true)?;
        while !state.shutdown.load(Ordering::Acquire) {
            if let Ok(mut pending) = state.pending_listener.lock() {
                if let Some(next_listener) = pending.take() {
                    listener = next_listener;
                }
            }
            loop {
                match listener.accept() {
                    Ok(stream) => {
                        let state_ref = state.clone();
                        let _ = thread::Builder::new()
                            .name("orca-daemon-conn".into())
                            .spawn(move || handle_connection(stream, state_ref));
                    }
                    Err(err) if err.kind() == io::ErrorKind::WouldBlock => break,
                    Err(_) => {
                        thread::sleep(Duration::from_millis(25));
                        break;
                    }
                }
            }
            if state.shutdown.load(Ordering::Acquire) {
                break;
            }
            match listener.wait_readable(100) {
                Ok(_) => {}
                Err(_) => thread::sleep(Duration::from_millis(25)),
            }
        }
    }

    // Brief grace window so any final shutdown RPC response finishes flushing to the socket.
    thread::sleep(Duration::from_millis(25));
    Ok(())
}

fn spawn_stream_writer_thread(
    client_id: String,
    stream_id: u64,
    mut writer: DaemonWriteHalf,
    rx: mpsc::Receiver<Vec<u8>>,
    state: Arc<DaemonState>,
) {
    let _ = thread::Builder::new()
        .name(format!("orca-stream-{client_id}"))
        .spawn(move || {
            while let Ok(bytes) = rx.recv() {
                if writer.write_all(&bytes).is_err() || writer.flush().is_err() {
                    break;
                }
            }
            if let Ok(mut map) = state.stream_clients.lock() {
                if map
                    .get(&client_id)
                    .is_some_and(|cur| cur.stream_id == stream_id)
                {
                    map.remove(&client_id);
                }
            }
        });
}

fn handle_connection(stream: DaemonStream, state: Arc<DaemonState>) {
    let Ok((read_half, mut writer)) = stream.into_split() else {
        return;
    };
    let mut reader = BufReader::new(read_half);
    let mut line_buf = Vec::new();
    let first_line = match read_bounded_line(&mut reader, &mut line_buf, MAX_HELLO_LINE_BYTES) {
        Ok(Some(l)) if !l.trim().is_empty() => l,
        _ => return,
    };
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
                resize_model: None,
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
                resize_model: None,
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
                resize_model: None,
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
                .is_some_and(|map| map.contains_key(&hello.client_id));
            if !has_control {
                let _ = write_ndjson_line(
                    &mut writer,
                    &HelloResponse {
                        msg_type: "hello",
                        ok: false,
                        error: Some(
                            "Stream connection requires an authenticated control client".into(),
                        ),
                        retryable: Some(true),
                        daemon_identity: None,
                        stream_framing: None,
                        visible_projection_snapshots: None,
                resize_model: None,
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
                resize_model: None,
            };
            // Register StreamClient BEFORE replying to hello so any createOrAttach sent immediately
            // after the client reads hello is guaranteed to see this stream client (events buffer in tx).
            let _ = writer.set_write_timeout(Some(STREAM_WRITE_TIMEOUT));
            let closer = writer.try_clone_closer().ok();
            let stream_id = state.next_conn_id.fetch_add(1, Ordering::AcqRel);
            let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(STREAM_CLIENT_QUEUE_CAP);
            let client = Arc::new(StreamClient {
                stream_id,
                framing,
                tx,
                closer,
            });
            let replaced = state
                .stream_clients
                .lock()
                .ok()
                .and_then(|mut map| map.insert(hello.client_id.clone(), client.clone()));
            if let Some(prev) = replaced {
                prev.close();
            }
            if write_ndjson_line(&mut writer, &resp).is_err() {
                if let Ok(mut map) = state.stream_clients.lock() {
                    if map
                        .get(&hello.client_id)
                        .is_some_and(|cur| cur.stream_id == stream_id)
                    {
                        map.remove(&hello.client_id);
                    }
                }
                client.close();
                return;
            }
            // Drop local Arc<StreamClient> so only state.stream_clients owns tx; removing it from
            // the map then immediately disconnects rx.recv() in the writer thread.
            drop(client);
            // Drop read_half immediately so on Windows synchronous named pipes ReadFile never
            // competes with WriteFile in the dedicated stream writer thread.
            drop(reader);
            spawn_stream_writer_thread(hello.client_id, stream_id, writer, rx, state);
        }
        "control" => {
            let conn_id = state.next_conn_id.fetch_add(1, Ordering::AcqRel);
            if let Ok(mut map) = state.control_clients.lock() {
                map.insert(hello.client_id.clone(), conn_id);
            }
            let resp = HelloResponse {
                msg_type: "hello",
                ok: true,
                error: None,
                retryable: None,
                daemon_identity: Some(state.identity.clone()),
                stream_framing: None,
                visible_projection_snapshots: Some(true),
                resize_model: if cfg!(windows) {
                    Some("conpty-viewport-v1")
                } else {
                    None
                },
            };
            if write_ndjson_line(&mut writer, &resp).is_err() {
                cleanup_control_client(&state, &hello.client_id, conn_id);
                return;
            }
            let shared_writer = Arc::new(Mutex::new(writer));
            while let Ok(Some(line)) =
                read_bounded_line(&mut reader, &mut line_buf, MAX_FRAME_BYTES)
            {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(req) = serde_json::from_str::<RpcEnvelope>(trimmed) else {
                    continue;
                };
                let is_notify = req.id.starts_with(NOTIFY_PREFIX);
                if req.req_type == "createOrAttach" {
                    // Run createOrAttach off the control reader thread so cancelCreateOrAttach
                    // on the same connection can wake and cancel waiting spawns immediately.
                    let st = Arc::clone(&state);
                    let cid = hello.client_id.clone();
                    let w = Arc::clone(&shared_writer);
                    let req_id = req.id;
                    let req_payload = req.payload;
                    let _ = thread::Builder::new()
                        .name("orca-create-pty".into())
                        .spawn(move || {
                            let (result, _) = dispatch_rpc(
                                &st,
                                &cid,
                                conn_id,
                                &req_id,
                                "createOrAttach",
                                &req_payload,
                            );
                            if !is_notify {
                                if let Ok(mut guard) = w.lock() {
                                    let _ = match result {
                                        Ok(payload) => write_ndjson_line(
                                            &mut *guard,
                                            &RpcResponseOk {
                                                id: req_id,
                                                ok: true,
                                                payload,
                                            },
                                        ),
                                        Err(error) => write_ndjson_line(
                                            &mut *guard,
                                            &RpcResponseErr {
                                                id: req_id,
                                                ok: false,
                                                error,
                                            },
                                        ),
                                    };
                                }
                            }
                        });
                    continue;
                }
                let (result, should_shutdown) = dispatch_rpc(
                    &state,
                    &hello.client_id,
                    conn_id,
                    &req.id,
                    &req.req_type,
                    &req.payload,
                );
                if !is_notify {
                    let write_res = shared_writer
                        .lock()
                        .map_err(|_| io::Error::other("writer lock poisoned"))
                        .and_then(|mut guard| match result {
                            Ok(payload) => write_ndjson_line(
                                &mut *guard,
                                &RpcResponseOk {
                                    id: req.id,
                                    ok: true,
                                    payload,
                                },
                            ),
                            Err(error) => write_ndjson_line(
                                &mut *guard,
                                &RpcResponseErr {
                                    id: req.id,
                                    ok: false,
                                    error,
                                },
                            ),
                        });
                    if write_res.is_err() {
                        if should_shutdown {
                            state.shutdown.store(true, Ordering::Release);
                        }
                        break;
                    }
                }
                if should_shutdown {
                    state.shutdown.store(true, Ordering::Release);
                    break;
                }
                if state.shutdown.load(Ordering::Acquire) {
                    break;
                }
            }
            cleanup_control_client(&state, &hello.client_id, conn_id);
        }
        #[cfg(unix)]
        "handover" => {
            // Fence against shutdownIfIdle before replying hello: once admitted, the guard keeps
            // in_flight_handover_imports > 0 across staging and commit until this handler exits.
            {
                let Ok(gate) = state.spawn_lock.lock() else {
                    return;
                };
                if gate.retiring {
                    let _ = write_ndjson_line(
                        &mut writer,
                        &HelloResponse {
                            msg_type: "hello",
                            ok: false,
                            error: Some("Daemon is retiring".into()),
                            retryable: Some(true),
                            daemon_identity: None,
                            stream_framing: None,
                            visible_projection_snapshots: None,
                            resize_model: None,
                        },
                    );
                    return;
                }
                state
                    .in_flight_handover_imports
                    .fetch_add(1, Ordering::AcqRel);
            }
            struct HandoverImportGuard(Arc<DaemonState>);
            impl Drop for HandoverImportGuard {
                fn drop(&mut self) {
                    self.0
                        .in_flight_handover_imports
                        .fetch_sub(1, Ordering::AcqRel);
                }
            }
            let _import_guard = HandoverImportGuard(state.clone());

            let resp = HelloResponse {
                msg_type: "hello",
                ok: true,
                error: None,
                retryable: None,
                daemon_identity: Some(state.identity.clone()),
                stream_framing: None,
                visible_projection_snapshots: None,
                resize_model: None,
            };
            if write_ndjson_line(&mut writer, &resp).is_err() {
                return;
            }
            let mut unix_stream = reader.into_inner().into_unix_stream();
            let io_timeout = std::time::Duration::from_secs(10);
            let _ = unix_stream.set_read_timeout(Some(io_timeout));
            let _ = unix_stream.set_write_timeout(Some(io_timeout));
            // Stage all received (fd, meta) pairs before committing so a mid-batch error or
            // disconnect never leaves partial dual ownership across source and target daemons.
            let mut staged: Vec<(std::os::fd::OwnedFd, crate::handover::HandoverSessionMeta)> =
                Vec::new();
            loop {
                match crate::handover::recv_session_fd(&mut unix_stream) {
                    Ok(Some((fd, meta))) => {
                        let sid = meta.session_id.clone();
                        staged.push((fd, meta));
                        if write_ndjson_line(&mut writer, &json!({ "ok": true, "sessionId": sid }))
                            .is_err()
                        {
                            return;
                        }
                    }
                    Ok(None) => {
                        // Hold spawn_lock across commit so shutdownIfIdle cannot retire between
                        // releasing the import guard and observing the published sessions.
                        let Ok(spawn_gate) = state.spawn_lock.lock() else {
                            let _ = write_ndjson_line(
                                &mut writer,
                                &json!({ "ok": false, "error": "spawn lock poisoned" }),
                            );
                            return;
                        };
                        if spawn_gate.retiring {
                            let _ = write_ndjson_line(
                                &mut writer,
                                &json!({ "ok": false, "error": "Daemon is retiring" }),
                            );
                            return;
                        }
                        // (session_id, claim_keys) committed so far; on a later failure the whole
                        // batch rolls back and the sender keeps sole ownership of every PTY.
                        let mut adopted: Vec<(String, Vec<String>)> = Vec::new();
                        let mut failed: Option<(String, String)> = None;
                        for (fd, meta) in staged {
                            let sid = meta.session_id.clone();
                            let inc = meta.incarnation_id.clone();
                            let agent_owners = meta.agent_owners.clone();
                            let state_sink = state.clone();
                            let sink: StreamSink = Arc::new(move |ev| state_sink.broadcast(ev));
                            let state_exit = state.clone();
                            let on_exit: ExitCallback = Arc::new(move |s, inc, code| {
                                state_exit.record_session_exited(s, inc, code)
                            });
                            match PtySession::adopt_from_fd(fd, meta, sink, on_exit) {
                                Ok(session) => {
                                    if let Ok(mut map) = state.sessions.lock() {
                                        map.insert(sid.clone(), session);
                                    }
                                    let mut claim_keys = Vec::new();
                                    if !agent_owners.is_empty() {
                                        if let Ok(mut owners) = state.agent_session_owners.lock() {
                                            for owner in agent_owners {
                                                let ensure = AgentSessionEnsureRequest {
                                                    claim: owner.claim.clone(),
                                                    surface: owner.surface.clone(),
                                                };
                                                if let Ok(claim_key) =
                                                    validate_agent_session_ensure(&ensure)
                                                {
                                                    owners.insert(
                                                        claim_key.clone(),
                                                        AgentSessionOwnerRecord {
                                                            claim: owner.claim,
                                                            surface: owner.surface,
                                                            generation: owner.generation,
                                                            pty_id: sid.clone(),
                                                            incarnation_id: inc.clone(),
                                                        },
                                                    );
                                                    claim_keys.push(claim_key);
                                                }
                                            }
                                        }
                                    }
                                    adopted.push((sid, claim_keys));
                                }
                                Err(err) => {
                                    failed = Some((sid, err));
                                    break;
                                }
                            }
                        }
                        if let Some((sid, err)) = failed {
                            // Release already-adopted FDs without signaling children.
                            if let Ok(mut map) = state.sessions.lock() {
                                for (adopted_sid, _) in &adopted {
                                    if let Some(session) = map.remove(adopted_sid) {
                                        session.finish_handover();
                                    }
                                }
                            }
                            if let Ok(mut owners) = state.agent_session_owners.lock() {
                                for (_, claim_keys) in &adopted {
                                    for key in claim_keys {
                                        owners.remove(key);
                                    }
                                }
                            }
                            let _ = write_ndjson_line(
                                &mut writer,
                                &json!({ "ok": false, "sessionId": sid, "error": err }),
                            );
                            return;
                        }
                        let _ = write_ndjson_line(
                            &mut writer,
                            &json!({ "ok": true, "adopted": adopted.len() }),
                        );
                        return;
                    }
                    Err(err) => {
                        let _ = write_ndjson_line(
                            &mut writer,
                            &json!({ "ok": false, "error": err.to_string() }),
                        );
                        return;
                    }
                }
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
                resize_model: None,
                },
            );
        }
    }
}

fn cleanup_control_client(state: &DaemonState, client_id: &str, conn_id: u64) {
    state.spawn_admission.cancel_connection(conn_id);
    let was_current = if let Ok(mut map) = state.control_clients.lock() {
        if map.get(client_id).copied() == Some(conn_id) {
            map.remove(client_id);
            true
        } else {
            false
        }
    } else {
        false
    };
    // Always detach this specific connection's session attachments (never a reconnected conn_id).
    let sessions: Vec<Arc<PtySession>> = state
        .sessions
        .lock()
        .map(|m| m.values().cloned().collect())
        .unwrap_or_default();
    for session in sessions {
        session.detach_client(client_id, conn_id);
    }
    if was_current {
        // Also close the paired stream writer thread and purge any abandoned history seed transfers.
        let removed_stream = state
            .stream_clients
            .lock()
            .ok()
            .and_then(|mut streams| streams.remove(client_id));
        if let Some(stream) = removed_stream {
            stream.close();
        }
        if let Ok(mut transfers) = state.history_transfers.lock() {
            transfers.retain(|_, tx| tx.client_id != client_id);
        }
    }
}

/// Returns `(rpc_result, should_shutdown_after_reply)`.
fn dispatch_rpc(
    state: &Arc<DaemonState>,
    client_id: &str,
    conn_id: u64,
    request_id: &str,
    req_type: &str,
    payload: &Value,
) -> (Result<Value, String>, bool) {
    match req_type {
        "ping" => (Ok(json!({ "pong": true })), false),
        "systemResolverHealth" => (
            Ok(json!({ "health": probe_system_resolver_health() })),
            false,
        ),
        "ptySpawnHealth" => {
            if probe_pty_spawn_health() {
                let coverage = if cfg!(windows) {
                    "handshake"
                } else {
                    "pty-spawn"
                };
                (Ok(json!({ "healthy": true, "coverage": coverage })), false)
            } else {
                (Err("PTY spawn health probe failed".into()), false)
            }
        }
        "asyncIoHealth" => (Ok(json!({ "state": "healthy", "pendingMs": 0 })), false),
        "fullDiskAccessStatus" => (
            Ok(json!({ "status": probe_full_disk_access_status() })),
            false,
        ),
        "startHistorySeedTransfer" => {
            let transfer_id = Uuid::new_v4().to_string();
            if let Ok(mut map) = state.history_transfers.lock() {
                let now = Instant::now();
                map.retain(|_, tx| now.saturating_duration_since(tx.created_at) < HISTORY_SEED_TRANSFER_TTL);
                if map.len() >= MAX_HISTORY_SEED_TRANSFERS {
                    return (Err("Too many active history seed transfers".into()), false);
                }
                map.insert(
                    transfer_id.clone(),
                    HistorySeedTransfer {
                        client_id: client_id.to_string(),
                        created_at: now,
                        chunks: BTreeMap::new(),
                        next_index: 0,
                        total_bytes: 0,
                    },
                );
            }
            (Ok(json!({ "transferId": transfer_id })), false)
        }
        "appendHistorySeedTransfer" => {
            let Some(transfer_id) = payload["transferId"].as_str() else {
                return (Err("missing transferId".into()), false);
            };
            // JS adapter sends `{ transferId, index, data }`; also accept legacy `chunk` key.
            let Some(chunk) = payload["data"]
                .as_str()
                .or_else(|| payload["chunk"].as_str())
            else {
                return (Err("missing history seed chunk data".into()), false);
            };
            if let Ok(mut map) = state.history_transfers.lock() {
                let Some(tx) = map.get_mut(transfer_id) else {
                    return (Err("Unknown history seed transfer".into()), false);
                };
                let idx = payload["index"]
                    .as_u64()
                    .map(|n| n as usize)
                    .unwrap_or(tx.next_index);
                let prev_len = tx.chunks.get(&idx).map_or(0, String::len);
                let next_total = tx.total_bytes.saturating_sub(prev_len) + chunk.len();
                if next_total > MAX_HISTORY_SEED_BYTES {
                    map.remove(transfer_id);
                    return (Err("History seed transfer exceeds size limit".into()), false);
                }
                tx.total_bytes = next_total;
                tx.chunks.insert(idx, chunk.to_string());
                tx.next_index = tx.next_index.max(idx + 1);
            }
            (Ok(json!({})), false)
        }
        "finishHistorySeedTransfer" => {
            let Some(transfer_id) = payload["transferId"].as_str() else {
                return (Err("missing transferId".into()), false);
            };
            let exists = state
                .history_transfers
                .lock()
                .ok()
                .is_some_and(|m| m.contains_key(transfer_id));
            if !exists {
                return (Err("Unknown history seed transfer".into()), false);
            }
            (Ok(json!({ "transferId": transfer_id })), false)
        }
        "abortHistorySeedTransfer" => {
            if let Some(transfer_id) = payload["transferId"].as_str() {
                if let Ok(mut map) = state.history_transfers.lock() {
                    map.remove(transfer_id);
                }
            }
            (Ok(json!({})), false)
        }
        "createOrAttach" => {
            let req: CreateOrAttachPayload = match serde_json::from_value(payload.clone()) {
                Ok(r) => r,
                Err(err) => return (Err(format!("invalid createOrAttach payload: {err}")), false),
            };
            if req.cols == 0
                || req.rows == 0
                || req.cols > MAX_TERMINAL_COLS
                || req.rows > MAX_TERMINAL_ROWS
            {
                return (
                    Err(format!(
                        "Invalid terminal dimensions: {}x{}",
                        req.cols, req.rows
                    )),
                    false,
                );
            }
            let validated_claim = match req.agent_session_ensure.as_ref() {
                Some(ensure) => match validate_agent_session_ensure(ensure) {
                    Ok(claim_key) => Some((claim_key, ensure.clone())),
                    Err(err) => return (Err(err.to_string()), false),
                },
                None => None,
            };
            let try_attach_existing = |validated_claim: &Option<(String, AgentSessionEnsureRequest)>| -> Option<Value> {
                if let Some((ref claim_key, _)) = validated_claim {
                    let existing_owner = state
                        .agent_session_owners
                        .lock()
                        .ok()
                        .and_then(|owners| owners.get(claim_key).cloned());
                    if let Some(owner) = existing_owner {
                        let adopted_session = state
                            .sessions
                            .lock()
                            .ok()
                            .and_then(|map| map.get(&owner.pty_id).cloned())
                            .filter(|s| s.is_alive());
                        if let Some(existing) = adopted_session {
                            existing.attach_client(client_id, conn_id);
                            let mut out = existing.create_or_attach_payload(false);
                            if let Some(obj) = out.as_object_mut() {
                                obj.insert(
                                    "agentSessionEnsure".into(),
                                    agent_session_ensure_result("adopted", &owner),
                                );
                            }
                            return Some(out);
                        }
                        if let Ok(mut owners) = state.agent_session_owners.lock() {
                            owners.remove(claim_key);
                        }
                    }
                }
                if let Ok(map) = state.sessions.lock() {
                    if let Some(existing) = map.get(&req.session_id) {
                        if existing.is_alive() {
                            existing.attach_client(client_id, conn_id);
                            let mut out = existing.create_or_attach_payload(false);
                            if let Some((claim_key, ensure)) = validated_claim.clone() {
                                let owner = AgentSessionOwnerRecord {
                                    claim: ensure.claim,
                                    surface: ensure.surface,
                                    generation: Uuid::new_v4().to_string(),
                                    pty_id: existing.session_id.clone(),
                                    incarnation_id: existing.incarnation_id.clone(),
                                };
                                if let Ok(mut owners) = state.agent_session_owners.lock() {
                                    owners.insert(claim_key, owner.clone());
                                }
                                if let Some(obj) = out.as_object_mut() {
                                    obj.insert(
                                        "agentSessionEnsure".into(),
                                        agent_session_ensure_result("adopted", &owner),
                                    );
                                }
                            }
                            return Some(out);
                        }
                    }
                }
                None
            };
            // Fast path: attaching to an existing live session never consumes spawn admission quota.
            {
                let Ok(spawn_gate) = state.spawn_lock.lock() else {
                    return (Err("spawn lock poisoned".into()), false);
                };
                if spawn_gate.retiring {
                    return (Err("Daemon is retiring".into()), false);
                }
                if let Some(out) = try_attach_existing(&validated_claim) {
                    return (Ok(out), false);
                }
                if req.attach_only == Some(true) {
                    return (Err(format!("Session {} not found", req.session_id)), false);
                }
            }
            let _admission_permit = match state.spawn_admission.admit(
                &req.session_id,
                request_id,
                conn_id,
                req.cancel_after_ms,
                || state.live_session_count(),
            ) {
                Ok(permit) => permit,
                Err(err) => return (Err(err), false),
            };
            // Serialize check + spawn + insert so concurrent createOrAttach for the same sessionId
            // or same agentSessionEnsure claim can never orphan a duplicate PTY.
            let Ok(spawn_gate) = state.spawn_lock.lock() else {
                return (Err("spawn lock poisoned".into()), false);
            };
            if spawn_gate.retiring {
                return (Err("Daemon is retiring".into()), false);
            }
            if let Some(out) = try_attach_existing(&validated_claim) {
                return (Ok(out), false);
            }
            if req.attach_only == Some(true) {
                return (Err(format!("Session {} not found", req.session_id)), false);
            }
            let transferred_seed = req.history_seed_transfer_id.as_deref().and_then(|tid| {
                state
                    .history_transfers
                    .lock()
                    .ok()
                    .and_then(|mut m| m.remove(tid))
                    .map(|t| {
                        let mut assembled = String::with_capacity(t.total_bytes);
                        for chunk in t.chunks.into_values() {
                            assembled.push_str(&chunk);
                        }
                        assembled
                    })
            });
            let seed_ref = transferred_seed
                .as_deref()
                .or(req.history_seed.as_deref());
            let state_sink = state.clone();
            let sink: StreamSink = Arc::new(move |ev| state_sink.broadcast(ev));
            let state_exit = state.clone();
            let on_exit: ExitCallback = Arc::new(move |sid, inc, code| {
                state_exit.record_session_exited(sid, inc, code)
            });
            let session = match PtySession::spawn(&req, seed_ref, sink, on_exit) {
                Ok(s) => s,
                Err(err) => return (Err(err), false),
            };
            session.attach_client(client_id, conn_id);
            let mut out = session.create_or_attach_payload(true);
            if let Some((claim_key, ensure)) = validated_claim {
                let owner = AgentSessionOwnerRecord {
                    claim: ensure.claim,
                    surface: ensure.surface,
                    generation: Uuid::new_v4().to_string(),
                    pty_id: session.session_id.clone(),
                    incarnation_id: session.incarnation_id.clone(),
                };
                if let Ok(mut owners) = state.agent_session_owners.lock() {
                    owners.insert(claim_key, owner.clone());
                }
                if let Some(obj) = out.as_object_mut() {
                    obj.insert(
                        "agentSessionEnsure".into(),
                        agent_session_ensure_result("created", &owner),
                    );
                }
            }
            if let Ok(mut map) = state.sessions.lock() {
                map.insert(req.session_id, session);
            }
            (Ok(out), false)
        }
        "cancelCreateOrAttach" => {
            let canceled = payload["sessionId"].as_str().is_some_and(|session_id| {
                let req_id = payload["requestId"].as_str();
                state.spawn_admission.cancel(session_id, req_id)
            });
            (Ok(json!({ "canceled": canceled })), false)
        }
        "write" => {
            let Ok(session) = get_session(state, payload) else {
                if let Some(sid) = payload["sessionId"].as_str() {
                    state.send_host_lost_exit(sid);
                }
                return (Err("Session not found".into()), false);
            };
            let Some(data) = payload["data"].as_str() else {
                return (Err("missing write data".into()), false);
            };
            (session.write_raw(data.as_bytes()).map(|()| json!({})), false)
        }
        "resize" => {
            let Ok(session) = get_session(state, payload) else {
                if let Some(sid) = payload["sessionId"].as_str() {
                    state.send_host_lost_exit(sid);
                }
                return (Err("Session not found".into()), false);
            };
            let Some(cols_u64) = payload["cols"].as_u64() else {
                return (Ok(json!({})), false);
            };
            let Some(rows_u64) = payload["rows"].as_u64() else {
                return (Ok(json!({})), false);
            };
            if cols_u64 == 0
                || rows_u64 == 0
                || cols_u64 > MAX_TERMINAL_COLS as u64
                || rows_u64 > MAX_TERMINAL_ROWS as u64
            {
                return (Ok(json!({})), false);
            }
            (
                session
                    .resize(cols_u64 as u16, rows_u64 as u16)
                    .map(|()| json!({})),
                false,
            )
        }
        "pausePty" => {
            if let Ok(session) = get_session(state, payload) {
                session.set_paused(true);
            }
            (Ok(json!({})), false)
        }
        "resumePty" => {
            if let Ok(session) = get_session(state, payload) {
                session.set_paused(false);
            }
            (Ok(json!({})), false)
        }
        "setSessionBackground" => {
            if let Ok(session) = get_session(state, payload) {
                let bg = payload["background"].as_bool().unwrap_or(false);
                session.set_background_and_emit(bg, |next_bg| {
                    state.broadcast(StreamEvent::SessionBackgroundMarker {
                        session_id: session.session_id.clone(),
                        background: next_bg,
                    });
                });
            }
            (Ok(json!({})), false)
        }
        "kill" => {
            let Some(session_id) = payload["sessionId"].as_str() else {
                return (Err("missing sessionId".into()), false);
            };
            let expected_inc = payload["expectedIncarnationId"].as_str();
            let require_no_agent = payload["requireNoAgentOwner"].as_bool() == Some(true);
            let require_unattached = payload["requireUnattached"].as_bool() == Some(true);
            let require_idle = payload["requireIdle"].as_bool() == Some(true);
            let is_fenced = expected_inc.is_some()
                || payload.get("requireNoAgentOwner").is_some()
                || payload.get("requireUnattached").is_some()
                || payload.get("requireIdle").is_some();
            if (is_fenced && expected_inc.is_none()) || require_idle {
                return (
                    Ok(json!({ "outcome": "refused", "reason": "unsupported" })),
                    false,
                );
            }

            let outcome = if let Ok(mut map) = state.sessions.lock() {
                if let Some(existing) = map.get(session_id) {
                    if let Some(exp) = expected_inc {
                        if existing.incarnation_id != exp {
                            return (
                                Ok(json!({ "outcome": "refused", "reason": "replaced" })),
                                false,
                            );
                        }
                    }
                    if require_no_agent
                        && (existing.launch_agent.is_some()
                            || state.has_agent_owner_for_pty(session_id, &existing.incarnation_id))
                    {
                        return (
                            Ok(json!({ "outcome": "refused", "reason": "claimed" })),
                            false,
                        );
                    }
                    if require_unattached && existing.has_attached_clients() {
                        return (
                            Ok(json!({ "outcome": "refused", "reason": "attached" })),
                            false,
                        );
                    }
                    let removed_inc = existing.incarnation_id.clone();
                    let removed = map.remove(session_id);
                    drop(map);
                    if let Ok(mut owners) = state.agent_session_owners.lock() {
                        owners.retain(|_, rec| {
                            !(rec.pty_id == session_id && rec.incarnation_id == removed_inc)
                        });
                    }
                    if let Some(s) = removed {
                        s.kill();
                    }
                    if is_fenced {
                        Ok(json!({ "outcome": "ended" }))
                    } else {
                        Ok(json!({}))
                    }
                } else if is_fenced {
                    Ok(json!({ "outcome": "already_exited" }))
                } else {
                    Err(format!("Session {session_id} not found"))
                }
            } else {
                Err("sessions lock poisoned".into())
            };
            (outcome, false)
        }
        "signal" => {
            let Ok(session) = get_session(state, payload) else {
                return (Err("Session not found".into()), false);
            };
            if let Some(sig) = payload["signal"].as_str() {
                session.send_signal(sig);
            }
            (Ok(json!({})), false)
        }
        "detach" => {
            if let Ok(session) = get_session(state, payload) {
                session.detach_client(client_id, conn_id);
                session.set_paused(false);
                session.report_focus_lost();
            }
            (Ok(json!({})), false)
        }
        "listSessions" => {
            let sessions: Vec<_> = state
                .sessions
                .lock()
                .map(|m| {
                    m.values()
                        .map(|s| {
                            let owners =
                                state.agent_owners_for_session(&s.session_id, &s.incarnation_id);
                            s.session_info(owners)
                        })
                        .collect()
                })
                .unwrap_or_default();
            (
                Ok(json!({ "sessions": sessions, "liveRelays": 0, "runningRelays": 0 })),
                false,
            )
        }
        "getCwd" => {
            let cwd = get_session(state, payload).ok().and_then(|s| s.cwd());
            (Ok(json!({ "cwd": cwd })), false)
        }
        "getSize" => {
            let size = get_session(state, payload).ok().map(|s| {
                let (cols, rows) = s.size();
                json!({ "cols": cols, "rows": rows })
            });
            (Ok(json!({ "size": size })), false)
        }
        "getSnapshot" => {
            let visible_projection = payload["visibleProjection"].as_bool().unwrap_or(false);
            if visible_projection {
                let snap = get_session(state, payload)
                    .ok()
                    .map(|s| s.get_visible_projection_snapshot());
                (Ok(json!({ "snapshot": snap })), false)
            } else {
                let scrollback_rows = payload["scrollbackRows"].as_u64().map(|n| n as usize);
                let snap = get_session(state, payload)
                    .ok()
                    .map(|s| s.get_snapshot(scrollback_rows));
                (Ok(json!({ "snapshot": snap })), false)
            }
        }
        "takePendingOutput" => {
            let Ok(session) = get_session(state, payload) else {
                return (Err("Session not found".into()), false);
            };
            let include_snapshot = payload["includeSnapshot"].as_bool().unwrap_or(false);
            let res = session.take_pending_output(include_snapshot);
            (serde_json::to_value(res).map_err(|e| e.to_string()), false)
        }
        "clearScrollback" => {
            if let Ok(session) = get_session(state, payload) {
                session.clear_scrollback();
            }
            (Ok(json!({})), false)
        }
        "resetInputModes" => {
            if let Ok(session) = get_session(state, payload) {
                session.reset_input_modes();
            }
            (Ok(json!({})), false)
        }
        "reportFocusLost" => {
            if let Ok(session) = get_session(state, payload) {
                session.report_focus_lost();
            }
            (Ok(json!({})), false)
        }
        "requestRepaint" => {
            if let Ok(session) = get_session(state, payload) {
                session.send_signal("SIGWINCH");
            }
            (Ok(json!({})), false)
        }
        "closeStartupQueryAuthority" => {
            let seq = get_session(state, payload)
                .map(|s| s.close_startup_query_authority())
                .unwrap_or(0);
            (Ok(json!({ "appliedSeq": seq })), false)
        }
        "setColorQueryReplyColors" => (Ok(json!({})), false),
        "setLaunchNote" => {
            if let Ok(session) = get_session(state, payload) {
                if let Some(change) = payload.get("change") {
                    session.apply_launch_note_change(change);
                }
            }
            (Ok(json!({})), false)
        }
        "getForegroundProcess" | "confirmForegroundProcess" => {
            let name = get_session(state, payload)
                .ok()
                .and_then(|s| s.foreground_process_name());
            (Ok(json!({ "foregroundProcess": name })), false)
        }
        "confirmShellForeground" => {
            let session = get_session(state, payload).ok();
            let actual = session.as_ref().and_then(|s| s.foreground_process_name());
            let has_children = session.as_ref().is_some_and(|s| s.has_child_processes());
            let confirmed = !has_children
                && actual
                    .as_deref()
                    .is_some_and(process_inspect::is_known_shell_name);
            (Ok(json!({ "confirmed": confirmed })), false)
        }
        "inspectProcess" => (handle_inspect_process(state, payload), false),
        "cancelProcessInspection" => (Ok(json!({})), false),
        #[cfg(unix)]
        "exportSessions" => {
            let Some(target_socket) = payload["targetSocketPath"].as_str() else {
                return (Err("missing targetSocketPath".into()), false);
            };
            let Some(target_token) = payload["targetToken"].as_str() else {
                return (Err("missing targetToken".into()), false);
            };
            // Holding the gate across export AND retirement makes the admission fence atomic:
            // no PTY can be admitted between the session snapshot and the retirement decision.
            let Ok(mut spawn_gate) = state.spawn_lock.lock() else {
                return (Err("spawn lock poisoned".into()), false);
            };
            let retire = payload["retire"].as_bool() == Some(true);
            let sessions: Vec<Arc<PtySession>> = state
                .sessions
                .lock()
                .map(|m| m.values().cloned().collect())
                .unwrap_or_default();
            let mut prepared = Vec::with_capacity(sessions.len());
            let mut prepared_sessions = Vec::with_capacity(sessions.len());
            for s in sessions {
                if let Some((fd, mut meta)) = s.prepare_handover() {
                    if let Ok(owners) = state.agent_session_owners.lock() {
                        meta.agent_owners = owners
                            .values()
                            .filter(|rec| {
                                rec.pty_id == s.session_id && rec.incarnation_id == s.incarnation_id
                            })
                            .map(|rec| crate::handover::HandoverAgentOwner {
                                claim: rec.claim.clone(),
                                surface: rec.surface.clone(),
                                generation: rec.generation.clone(),
                                pty_id: rec.pty_id.clone(),
                            })
                            .collect();
                    }
                    prepared.push((fd, meta));
                    prepared_sessions.push(s);
                }
            }
            match crate::handover::push_sessions_to_target(target_socket, target_token, &prepared) {
                Ok(exported) => {
                    let ids: Vec<String> = prepared_sessions
                        .iter()
                        .map(|s| s.session_id.clone())
                        .collect();
                    let transferred_keys: Vec<(String, String)> = prepared_sessions
                        .iter()
                        .map(|s| (s.session_id.clone(), s.incarnation_id.clone()))
                        .collect();
                    if let Ok(mut map) = state.sessions.lock() {
                        for id in &ids {
                            map.remove(id);
                        }
                    }
                    if let Ok(mut owners) = state.agent_session_owners.lock() {
                        owners.retain(|_, rec| {
                            !transferred_keys
                                .iter()
                                .any(|(sid, inc)| rec.pty_id == *sid && rec.incarnation_id == *inc)
                        });
                    }
                    for s in prepared_sessions {
                        s.finish_handover();
                    }
                    let retiring = retire && state.live_session_count() == 0;
                    if retiring {
                        spawn_gate.retiring = true;
                    }
                    (
                        Ok(json!({ "exported": exported, "sessionIds": ids, "retiring": retiring })),
                        retiring,
                    )
                }
                Err(err) => {
                    for s in prepared_sessions {
                        s.abort_handover();
                    }
                    (Err(err), false)
                }
            }
        }
        #[cfg(unix)]
        "rebindEndpoint" => {
            let Some(socket_path) = payload["socketPath"].as_str() else {
                return (Err("missing socketPath".into()), false);
            };
            let Some(token_path) = payload["tokenPath"].as_str() else {
                return (Err("missing tokenPath".into()), false);
            };
            let new_listener = match DaemonListener::bind(socket_path) {
                Ok(l) => l,
                Err(crate::endpoint::EndpointError::Occupied) => {
                    return (Err("endpoint occupied".into()), false);
                }
                Err(crate::endpoint::EndpointError::Io(err)) => {
                    return (Err(format!("rebind failed: {err}")), false);
                }
            };
            if let Err(err) = new_listener.set_nonblocking(true) {
                return (Err(format!("set_nonblocking failed: {err}")), false);
            }
            if let Err(err) =
                write_secret_file(std::path::Path::new(token_path), state.token.as_bytes())
            {
                return (Err(format!("write token failed: {err}")), false);
            }
            if let Some(pid_path) = payload["pidPath"].as_str() {
                let (linux_start_ticks, boot_id) = crate::read_linux_incarnation_evidence();
                let record = crate::protocol::DaemonPidRecord {
                    pid: state.identity.pid,
                    started_at_ms: state.identity.started_at_ms,
                    entry_path: state.identity.entry_path.clone(),
                    app_version: state.identity.app_version.clone(),
                    launch_nonce: Some(state.identity.launch_nonce.clone()),
                    spawner_exec_path: state.identity.spawner_exec_path.clone(),
                    linux_start_ticks,
                    boot_id,
                    cgroup_unit: crate::read_linux_cgroup_scope_unit(),
                };
                if let Err(err) = write_pid_record(std::path::Path::new(pid_path), &record) {
                    return (Err(format!("write pid record failed: {err}")), false);
                }
            }
            if let Ok(mut pending) = state.pending_listener.lock() {
                *pending = Some(new_listener);
            }
            (Ok(json!({ "rebound": true })), false)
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
            (Ok(json!({})), true)
        }
        "shutdownIfIdle" => {
            // Commit retirement while spawn_lock is held so createOrAttach and handover imports
            // cannot race past it.
            let retiring = match state.spawn_lock.try_lock() {
                Ok(mut gate) => {
                    if state.in_flight_handover_imports.load(Ordering::Acquire) == 0
                        && state.live_session_count() == 0
                    {
                        gate.retiring = true;
                        true
                    } else {
                        false
                    }
                }
                Err(_) => false,
            };
            (Ok(json!({ "retiring": retiring })), retiring)
        }
        other => (Err(format!("Unsupported daemon request: {other}")), false),
    }
}

fn validate_agent_session_ensure(req: &AgentSessionEnsureRequest) -> Result<String, &'static str> {
    let claim = req
        .claim
        .as_object()
        .ok_or("agent_session_identity_required")?;
    let surface = req
        .surface
        .as_object()
        .ok_or("agent_session_identity_required")?;
    if claim.get("digestVersion").and_then(Value::as_u64) != Some(1) {
        return Err("agent_session_identity_required");
    }
    fn non_empty<'a>(obj: &'a serde_json::Map<String, Value>, key: &str) -> Option<&'a str> {
        obj.get(key)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
    }
    let agent = non_empty(claim, "agent").ok_or("agent_session_identity_required")?;
    let _key_id = non_empty(claim, "keyId").ok_or("agent_session_identity_required")?;
    let identity_digest =
        non_empty(claim, "identityDigest").ok_or("agent_session_identity_required")?;
    let scope_digest =
        non_empty(claim, "worktreeScopeDigest").ok_or("agent_session_identity_required")?;
    let _wt = non_empty(surface, "worktreeId").ok_or("agent_session_identity_required")?;
    let _tab = non_empty(surface, "tabId").ok_or("agent_session_identity_required")?;
    let _leaf = non_empty(surface, "leafId").ok_or("agent_session_identity_required")?;
    let _handle = non_empty(surface, "terminalHandle").ok_or("agent_session_identity_required")?;
    Ok(format!("{agent}:{identity_digest}:{scope_digest}"))
}

fn agent_session_owner_binding(owner: &AgentSessionOwnerRecord) -> Value {
    json!({
        "claim": owner.claim,
        "generation": owner.generation,
        "phase": "live",
        "ptyId": owner.pty_id,
        "surface": owner.surface
    })
}

fn agent_session_ensure_result(disposition: &str, owner: &AgentSessionOwnerRecord) -> Value {
    json!({
        "disposition": disposition,
        "owner": agent_session_owner_binding(owner)
    })
}

#[cfg(unix)]
fn unverifiable_foreground_evidence(
    state: &DaemonState,
    observation_epoch: u64,
    session_id: &str,
    incarnation_id: &str,
    reason: &str,
) -> Value {
    json!({
        "authorityGeneration": state.authority_generation,
        "observationEpoch": observation_epoch,
        "capturedAgeMs": 0,
        "ptyId": session_id,
        "ptyIncarnationId": incarnation_id,
        "verdict": "unverifiable",
        "reason": reason,
    })
}

#[cfg(unix)]
fn exited_foreground_evidence(
    state: &DaemonState,
    session_id: &str,
    tombstone: &ExitedTombstone,
) -> Value {
    json!({
        "authorityGeneration": state.authority_generation,
        "observationEpoch": state.next_observation_epoch(),
        "capturedAgeMs": 0,
        "ptyId": session_id,
        "ptyIncarnationId": tombstone.incarnation_id,
        "verdict": "exited",
        "reason": format!("pty_exit_{}", tombstone.exit_code),
    })
}

#[cfg(unix)]
fn build_unix_foreground_evidence(
    state: &DaemonState,
    session_id: &str,
    incarnation_id: &str,
    obs: &crate::session::UnixProcessObservation,
    non_shell_fg: bool,
) -> Value {
    let (Some(shell_pid), Some(shell_start)) =
        (obs.shell_pid.filter(|&p| p > 0), obs.shell_start_identity)
    else {
        return unverifiable_foreground_evidence(
            state,
            obs.observation_epoch,
            session_id,
            incarnation_id,
            "anchor_missing",
        );
    };
    let (Some(tty), Some(fg_pgrp)) = (obs.tty.as_deref(), obs.foreground_pgrp.filter(|&p| p > 0))
    else {
        return unverifiable_foreground_evidence(
            state,
            obs.observation_epoch,
            session_id,
            incarnation_id,
            "fence_incomplete",
        );
    };

    let mut fence = json!({
        "platform": "posix",
        "shellPid": shell_pid,
        "shellStartTime": shell_start.to_string(),
        "tty": tty,
        "foregroundPgid": fg_pgrp,
    });

    let process_name = if non_shell_fg {
        if let Some(ref fg_name) = obs.foreground_process {
            let Some(fg_start) = obs.foreground_process_start_identity else {
                return unverifiable_foreground_evidence(
                    state,
                    obs.observation_epoch,
                    session_id,
                    incarnation_id,
                    "candidate_start_time_missing",
                );
            };
            fence["process"] = json!({
                "pid": fg_pgrp,
                "startTime": fg_start.to_string(),
            });
            Value::String(fg_name.clone())
        } else {
            Value::Null
        }
    } else {
        Value::Null
    };

    json!({
        "authorityGeneration": state.authority_generation,
        "observationEpoch": obs.observation_epoch,
        "capturedAgeMs": 0,
        "ptyId": session_id,
        "ptyIncarnationId": incarnation_id,
        "verdict": "live",
        "processName": process_name,
        "fence": fence,
    })
}

fn handle_inspect_process(state: &DaemonState, payload: &Value) -> Result<Value, String> {
    let Some(session_id) = payload["sessionId"].as_str() else {
        return Err("missing sessionId".into());
    };
    let expected_inc = payload["expectedIncarnationId"].as_str();

    #[cfg(not(unix))]
    {
        let Ok(session) = get_session(state, payload) else {
            if state.has_exited_tombstone(session_id, expected_inc) {
                return Ok(json!({
                    "foregroundProcess": Value::Null,
                    "hasChildProcesses": false,
                    "verdict": "exited"
                }));
            }
            return Err(format!("Session {session_id} not found"));
        };
        if let Some(exp) = expected_inc {
            if session.incarnation_id != exp {
                return Err(format!("Session {session_id} incarnation mismatch"));
            }
        }
        let fg = session.foreground_process_name();
        let has_bg_children = session.has_child_processes();
        let non_shell_fg = fg
            .as_deref()
            .is_some_and(|name| !process_inspect::is_known_shell_name(name));
        let has_child = has_bg_children || non_shell_fg;
        let idle_shell_proven = !has_child
            && fg
                .as_deref()
                .is_some_and(process_inspect::is_known_shell_name);
        Ok(json!({
            "foregroundProcess": fg,
            "hasChildProcesses": has_child,
            "idleShellProven": idle_shell_proven,
            "runningWork": "unverifiable"
        }))
    }

    #[cfg(unix)]
    {
        let foreground_only = payload["foregroundOnly"].as_bool() == Some(true);
        let session = get_session(state, payload).ok().filter(|s| s.is_alive());
        let Some(session) = session else {
            if let Some(tombstone) =
                expected_inc.and_then(|inc| state.find_exited_tombstone(session_id, inc))
            {
                let mut out = json!({
                    "foregroundProcess": Value::Null,
                    "hasChildProcesses": foreground_only,
                    "foregroundProcessEvidence": exited_foreground_evidence(state, session_id, &tombstone),
                });
                if foreground_only {
                    out["childProcessEvidence"] = json!("unverifiable");
                }
                return Ok(out);
            }
            return Err(format!("Session {session_id} not found"));
        };

        let incarnation_matches = expected_inc.is_none_or(|exp| exp == session.incarnation_id);
        if !incarnation_matches {
            let still_current =
                session.is_alive() && state.is_current_session(session_id, &session);
            let reason = if still_current {
                "incarnation_mismatch"
            } else {
                "session_changed"
            };
            return Ok(json!({
                "foregroundProcess": Value::Null,
                "hasChildProcesses": true,
                "childProcessEvidence": "unverifiable",
                "foregroundProcessEvidence": unverifiable_foreground_evidence(
                    state,
                    state.next_observation_epoch(),
                    session_id,
                    &session.incarnation_id,
                    reason,
                ),
                "runningWork": "unverifiable",
            }));
        }

        let obs = session.observe_unix_process(|| state.next_observation_epoch());
        let fg = obs.as_ref().and_then(|o| o.foreground_process.clone());
        let non_shell_fg = obs.as_ref().is_some_and(|o| match o.foreground_process.as_deref() {
            Some(name) => !process_inspect::is_known_shell_name(name),
            None => o
                .foreground_pgrp
                .is_some_and(|pgrp| o.shell_pid.is_some_and(|sp| pgrp != sp as i32)),
        });

        let still_current = session.is_alive() && state.is_current_session(session_id, &session);
        let Some(obs) = obs.filter(|_| still_current) else {
            return Ok(json!({
                "foregroundProcess": fg,
                "hasChildProcesses": true,
                "childProcessEvidence": "unverifiable",
                "foregroundProcessEvidence": unverifiable_foreground_evidence(
                    state,
                    state.next_observation_epoch(),
                    session_id,
                    &session.incarnation_id,
                    "session_changed",
                ),
                "runningWork": "unverifiable",
            }));
        };

        let evidence = build_unix_foreground_evidence(
            state,
            session_id,
            &session.incarnation_id,
            &obs,
            non_shell_fg,
        );
        let is_live_evidence = evidence["verdict"] == "live";
        let top_foreground = if is_live_evidence {
            if non_shell_fg {
                obs.foreground_process.clone()
            } else {
                None
            }
        } else {
            obs.foreground_process.clone()
        };
        let has_child = obs.has_bg_children || non_shell_fg;
        let idle_shell_proven = is_live_evidence
            && !has_child
            && obs
                .shell_pid
                .is_some_and(|sp| obs.foreground_pgrp == Some(sp as i32))
            && obs
                .foreground_process
                .as_deref()
                .is_some_and(process_inspect::is_known_shell_name);
        let mut out = json!({
            "foregroundProcess": top_foreground,
            "hasChildProcesses": has_child,
            "foregroundProcessEvidence": evidence,
            "runningWork": "unverifiable",
        });
        if !is_live_evidence && !has_child {
            out["hasChildProcesses"] = json!(true);
            out["childProcessEvidence"] = json!("unverifiable");
        }
        if idle_shell_proven {
            out["idleShellProven"] = json!(true);
        }
        Ok(out)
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

fn probe_system_resolver_health() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        match crate::macos_login_watch::check_macos_resolver_status() {
            crate::macos_login_watch::ResolverStatus::Healthy => "healthy",
            crate::macos_login_watch::ResolverStatus::Unhealthy => "unhealthy",
            crate::macos_login_watch::ResolverStatus::TransientError => "unknown",
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        "healthy"
    }
}

fn probe_full_disk_access_status() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        use std::io::Read;
        let Some(home) = std::env::var_os("HOME").filter(|h| !h.is_empty()) else {
            return "unknown";
        };
        let tcc_path = std::path::PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join("com.apple.TCC")
            .join("TCC.db");
        match std::fs::File::open(&tcc_path).and_then(|mut f| {
            let mut buf = [0u8; 1];
            f.read(&mut buf)
        }) {
            Ok(_) => "granted",
            Err(err) if err.kind() == io::ErrorKind::PermissionDenied => "denied",
            Err(_) => "unknown",
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        "unsupported"
    }
}

fn probe_pty_spawn_health() -> bool {
    // On Windows, opening and immediately closing a throwaway ConPTY blocks synchronously in
    // ClosePseudoConsole while conhost.exe drains and can exceed HEALTH_CHECK_TIMEOUT_MS (3s);
    // match Node's handshake-only coverage on Windows.
    #[cfg(windows)]
    {
        true
    }
    #[cfg(not(windows))]
    {
        portable_pty::native_pty_system()
            .openpty(portable_pty::PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .is_ok()
    }
}

fn spawn_login_session_watcher(state: &Arc<DaemonState>, enabled: bool) {
    #[cfg(target_os = "macos")]
    if enabled {
        use crate::macos_login_watch::{
            check_macos_resolver_status, run_macos_login_pam_probe, LoginSessionWatchMachine,
            ResolverStatus, WatchDecision,
        };
        let state = Arc::clone(state);
        let _ = thread::Builder::new()
            .name("orca-login-watch".into())
            .spawn(move || {
                let mut machine = LoginSessionWatchMachine::with_defaults();
                let started = Instant::now();
                let mut last_wall = std::time::SystemTime::now();
                // Initial startup probe to arm the watcher once a valid GUI login session is proven.
                if !state.shutdown.load(Ordering::Acquire) {
                    let outcome = run_macos_login_pam_probe();
                    let resolver = check_macos_resolver_status();
                    let _ = machine.observe_probe(
                        started.elapsed().as_millis() as u64,
                        outcome,
                        resolver,
                    );
                }
                while !state.shutdown.load(Ordering::Acquire) {
                    for _ in 0..LOGIN_SESSION_WATCH_POLL_INTERVAL_SECS {
                        if state.shutdown.load(Ordering::Acquire) {
                            return;
                        }
                        thread::sleep(Duration::from_secs(1));
                    }
                    let now_wall = std::time::SystemTime::now();
                    let wall_elapsed_ms = now_wall
                        .duration_since(last_wall)
                        .map(|d| d.as_millis() as u64)
                        .unwrap_or(0);
                    last_wall = now_wall;
                    let expected_ms = LOGIN_SESSION_WATCH_POLL_INTERVAL_SECS * 1000;
                    machine.observe_gap(wall_elapsed_ms.saturating_sub(expected_ms));

                    let resolver = check_macos_resolver_status();
                    if machine.can_short_circuit_on_healthy_resolver()
                        && resolver != ResolverStatus::Unhealthy
                    {
                        continue;
                    }
                    let outcome = run_macos_login_pam_probe();
                    let resolver_after = check_macos_resolver_status();
                    if machine.observe_probe(
                        started.elapsed().as_millis() as u64,
                        outcome,
                        resolver_after,
                    ) == WatchDecision::Retire
                    {
                        state.shutdown.store(true, Ordering::Release);
                        return;
                    }
                }
            });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (state, enabled);
    }
}
