mod process_inspect;
mod pty_session;
mod server;
mod startup_vt_filter;
#[cfg(unix)]
mod unix_pty;
mod windows_conpty;
mod wire;

use pty_session::{DataCallback, EventCallback, HostEvent, PtySession, SpawnRequest};
use serde::Deserialize;
use server::{
    constant_time_eq, read_token_file, write_pid_record, ControllerRegistration, OutboundHub,
    PlatformListener,
};
use std::collections::{HashMap, VecDeque};
use std::io::{self, BufReader};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

pub(crate) const PROTOCOL_VERSION: &str = "pty-bridge-v1";
const MAX_CONCURRENT_SPAWNS: usize = 8;
const MAX_QUEUED_SPAWNS: usize = 64;
const DEFAULT_IDLE_TIMEOUT_MS: u64 = 15_000;
// A crashed daemon's PTYs are unreachable until crash adoption ships; a respawned daemon reconnects
// in well under a second (an 8 s cold-start hello at worst), so this leaves an adopter ample time.
const DEFAULT_CRASH_ORPHAN_TTL_MS: u64 = 60_000;
const HELLO_TIMEOUT: Duration = Duration::from_secs(5);

struct QueuedSpawn {
    epoch: u64,
    id: Option<u64>,
    req: SpawnRequest,
}

#[derive(Default)]
struct InFlightSpawn {
    queued: bool,
    cancelled: bool,
    dispose_reply_ids: Vec<(u64, Option<u64>)>,
}

#[derive(Default)]
struct SpawnPoolState {
    queue: VecDeque<QueuedSpawn>,
    in_flight: HashMap<u32, InFlightSpawn>,
    closed: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommandEnvelope {
    id: Option<u64>,
    #[serde(flatten)]
    op: CommandOp,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum CommandOp {
    #[serde(rename_all = "camelCase")]
    Hello {
        token: String,
        #[serde(default)]
        claim_controller: bool,
        handover_id: Option<String>,
        #[serde(default)]
        start_buffered: bool,
    },
    Ping,
    #[serde(rename_all = "camelCase")]
    AssignHostJob {
        #[serde(default = "default_true")]
        allow_breakaway: bool,
    },
    Spawn(SpawnRequest),
    #[serde(rename_all = "camelCase")]
    Resize {
        pty_id: u32,
        cols: u16,
        rows: u16,
        pixels: Option<[u16; 2]>,
    },
    #[serde(rename_all = "camelCase")]
    Pause {
        pty_id: u32,
    },
    #[serde(rename_all = "camelCase")]
    Resume {
        pty_id: u32,
    },
    #[serde(rename_all = "camelCase")]
    Clear {
        pty_id: u32,
    },
    #[serde(rename_all = "camelCase")]
    Signal {
        pty_id: u32,
        signal: String,
    },
    #[serde(rename_all = "camelCase")]
    Kill {
        pty_id: u32,
        signal: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    TerminateJob {
        pty_id: u32,
        #[serde(default)]
        shell_pid: Option<u32>,
    },
    #[serde(rename_all = "camelCase")]
    ListJobPids {
        pty_id: u32,
    },
    #[serde(rename_all = "camelCase")]
    Inspect {
        pty_id: u32,
    },
    #[serde(rename_all = "camelCase")]
    WriteToForeground {
        pty_id: u32,
        expected_fg_pgid: i32,
        expected_leader: String,
        data: String,
    },
    #[serde(rename_all = "camelCase")]
    Dispose {
        pty_id: u32,
    },
    #[serde(rename_all = "camelCase")]
    GetReplayBuffer {
        pty_id: u32,
    },
    #[serde(rename_all = "camelCase")]
    PrepareHandover {
        handover_id: Option<String>,
    },
    AbortHandover,
    ResumeStream,
    Detach,
    ShutdownIfIdle,
    Shutdown,
}

struct HostState {
    sessions: Arc<Mutex<HashMap<u32, Arc<PtySession>>>>,
    spawn_pool: Arc<(Mutex<SpawnPoolState>, Condvar)>,
    hub: Arc<OutboundHub>,
    next_pty_id: AtomicU32,
}

enum LoopControl {
    Continue,
    Detach,
    Shutdown,
}

fn finish_in_flight_dispose(
    sessions: &Arc<Mutex<HashMap<u32, Arc<PtySession>>>>,
    lock: &Mutex<SpawnPoolState>,
    cvar: &Condvar,
    hub: &Arc<OutboundHub>,
    pty_id: u32,
    session_to_remove: Option<&Arc<PtySession>>,
    spawn_error_reply: Option<(u64, Option<u64>, String)>,
) {
    if let Some((epoch, spawn_id, err)) = spawn_error_reply {
        hub.send_reply(epoch, spawn_id, Err(err));
    }
    loop {
        let dispose_ids = {
            let mut map = sessions.lock().unwrap_or_else(|e| e.into_inner());
            let mut pool = lock.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(session) = session_to_remove {
                if map.get(&pty_id).is_some_and(|s| Arc::ptr_eq(s, session)) {
                    map.remove(&pty_id);
                }
            }
            let pending = pool
                .in_flight
                .get_mut(&pty_id)
                .map(|f| std::mem::take(&mut f.dispose_reply_ids))
                .unwrap_or_default();
            if pending.is_empty() {
                pool.in_flight.remove(&pty_id);
                cvar.notify_all();
                return;
            }
            pending
        };
        for (dispose_epoch, dispose_id) in dispose_ids {
            hub.send_reply(dispose_epoch, dispose_id, Ok(serde_json::json!({})));
        }
    }
}

fn close_and_drain_spawn_pool(spawn_pool: &Arc<(Mutex<SpawnPoolState>, Condvar)>) {
    let (lock, cvar) = &**spawn_pool;
    let deadline = std::time::Instant::now() + Duration::from_millis(1_000);
    let mut pool = lock.lock().unwrap_or_else(|e| e.into_inner());
    pool.closed = true;
    pool.queue.clear();
    pool.in_flight.retain(|_, flight| !flight.queued);
    for flight in pool.in_flight.values_mut() {
        flight.cancelled = true;
    }
    cvar.notify_all();
    // Wait briefly for in-flight workers to finish cancelling/disposing their spawns and
    // scheduling any Unix SIGKILL escalations before drain_pending_dispose_escalations runs.
    while !pool.in_flight.is_empty() {
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() {
            break;
        }
        let (next, _) = cvar
            .wait_timeout(pool, remaining)
            .unwrap_or_else(|e| e.into_inner());
        pool = next;
    }
}

fn dispose_all_sessions(sessions: &Arc<Mutex<HashMap<u32, Arc<PtySession>>>>) {
    let all: Vec<Arc<PtySession>> = {
        let mut map = sessions.lock().unwrap_or_else(|e| e.into_inner());
        map.drain().map(|(_, session)| session).collect()
    };
    for session in &all {
        session.hangup_for_dispose();
    }
    #[cfg(unix)]
    pty_session::drain_pending_dispose_escalations(&all);
}

fn start_spawn_workers(state: &Arc<HostState>) {
    let emit_data: DataCallback = {
        let hub_ref = Arc::clone(&state.hub);
        Arc::new(move |pty_id: u32, fg_pgid: i32, bytes: &[u8]| {
            hub_ref.emit_data(pty_id, fg_pgid, bytes);
        })
    };

    let emit_event: EventCallback = {
        let hub_ref = Arc::clone(&state.hub);
        Arc::new(move |event: HostEvent| {
            hub_ref.emit_event(event);
        })
    };

    let on_exit_cleanup: Arc<dyn Fn(u32, usize) + Send + Sync> = {
        let sessions_ref = Arc::clone(&state.sessions);
        Arc::new(move |pty_id: u32, session_ptr: usize| {
            let mut map = sessions_ref.lock().unwrap_or_else(|e| e.into_inner());
            if map
                .get(&pty_id)
                .is_some_and(|s| Arc::as_ptr(s) as usize == session_ptr)
            {
                map.remove(&pty_id);
            }
        })
    };

    let mut spawned_workers = 0usize;
    for worker_idx in 0..MAX_CONCURRENT_SPAWNS {
        let sessions_ref = Arc::clone(&state.sessions);
        let pool_ref = Arc::clone(&state.spawn_pool);
        let hub_ref = Arc::clone(&state.hub);
        let emit_data_ref = Arc::clone(&emit_data);
        let emit_event_ref = Arc::clone(&emit_event);
        let on_exit_ref = Arc::clone(&on_exit_cleanup);
        let spawned = std::thread::Builder::new()
            .name(format!("pty-spawn-w{worker_idx}"))
            .spawn(move || {
                let (lock, cvar) = &*pool_ref;
                loop {
                    let task = {
                        let mut pool = lock.lock().unwrap_or_else(|e| e.into_inner());
                        while pool.queue.is_empty() && !pool.closed {
                            pool = cvar.wait(pool).unwrap_or_else(|e| e.into_inner());
                        }
                        if pool.closed {
                            return;
                        }
                        let Some(next) = pool.queue.pop_front() else {
                            continue;
                        };
                        if let Some(flight) = pool.in_flight.get_mut(&next.req.pty_id) {
                            flight.queued = false;
                        }
                        next
                    };
                    let pty_id = task.req.pty_id;
                    let id = task.id;
                    let epoch = task.epoch;
                    let spawn_res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        PtySession::spawn(
                            task.req,
                            Arc::clone(&emit_data_ref),
                            Arc::clone(&emit_event_ref),
                            Arc::clone(&on_exit_ref),
                        )
                    }))
                    .unwrap_or_else(|_| Err("PTY spawn panicked unexpectedly".to_string()));

                    // Declare `pending_io` before `session` so any panic unwind drops `reader_file`
                    // before `WinConPtyMaster` (`ClosePseudoConsole`).
                    enum SpawnCommit {
                        Cancelled(Option<(pty_session::PendingSessionIo, Arc<PtySession>)>),
                        Published {
                            pending_io: pty_session::PendingSessionIo,
                            session: Arc<PtySession>,
                            info: pty_session::SpawnResponse,
                        },
                        Failed {
                            err: String,
                            dispose_ids: Vec<(u64, Option<u64>)>,
                        },
                    }

                    // Atomically publish OR mark retiring under the same lock order as CommandOp::Dispose.
                    let outcome = {
                        let mut map = sessions_ref.lock().unwrap_or_else(|e| e.into_inner());
                        let mut pool = lock.lock().unwrap_or_else(|e| e.into_inner());
                        let is_cancelled =
                            pool.closed || pool.in_flight.get(&pty_id).is_none_or(|f| f.cancelled);
                        if is_cancelled {
                            SpawnCommit::Cancelled(spawn_res.ok().map(|(s, _, io)| (io, s)))
                        } else {
                            match spawn_res {
                                Ok((session, info, pending_io)) => {
                                    map.insert(pty_id, Arc::clone(&session));
                                    SpawnCommit::Published {
                                        pending_io,
                                        session,
                                        info,
                                    }
                                }
                                Err(err) => {
                                    let flight = pool.in_flight.remove(&pty_id).unwrap_or_default();
                                    cvar.notify_all();
                                    SpawnCommit::Failed {
                                        err,
                                        dispose_ids: flight.dispose_reply_ids,
                                    }
                                }
                            }
                        }
                    };

                    match outcome {
                        SpawnCommit::Cancelled(maybe_spawned) => {
                            if let Some((pending_io, session)) = maybe_spawned {
                                session.dispose_cancelled_spawn(pending_io);
                            }
                            finish_in_flight_dispose(
                                &sessions_ref,
                                lock,
                                cvar,
                                &hub_ref,
                                pty_id,
                                None,
                                Some((epoch, id, "spawn cancelled".to_string())),
                            );
                        }
                        SpawnCommit::Published {
                            pending_io,
                            session,
                            info,
                        } => {
                            let payload = serde_json::to_value(info)
                                .map_err(|err| format!("serialize spawn response: {err}"));
                            hub_ref.send_reply(epoch, id, payload);
                            let cancelled_during_reply = {
                                let pool = lock.lock().unwrap_or_else(|e| e.into_inner());
                                pool.closed
                                    || pool.in_flight.get(&pty_id).is_some_and(|f| f.cancelled)
                            };
                            if cancelled_during_reply {
                                session.dispose_cancelled_spawn(pending_io);
                                finish_in_flight_dispose(
                                    &sessions_ref,
                                    lock,
                                    cvar,
                                    &hub_ref,
                                    pty_id,
                                    Some(&session),
                                    None,
                                );
                            } else {
                                session.start_io(pending_io);
                                let needs_late_dispose = {
                                    let mut pool = lock.lock().unwrap_or_else(|e| e.into_inner());
                                    let cancelled = pool.closed
                                        || pool.in_flight.get(&pty_id).is_some_and(|f| f.cancelled);
                                    if !cancelled {
                                        pool.in_flight.remove(&pty_id);
                                        cvar.notify_all();
                                    }
                                    cancelled
                                };
                                if needs_late_dispose {
                                    session.dispose();
                                    finish_in_flight_dispose(
                                        &sessions_ref,
                                        lock,
                                        cvar,
                                        &hub_ref,
                                        pty_id,
                                        Some(&session),
                                        None,
                                    );
                                }
                            }
                        }
                        SpawnCommit::Failed { err, dispose_ids } => {
                            hub_ref.send_reply(epoch, id, Err(err));
                            for (dispose_epoch, dispose_id) in dispose_ids {
                                hub_ref.send_reply(dispose_epoch, dispose_id, Ok(serde_json::json!({})));
                            }
                        }
                    }
                }
            });
        match spawned {
            Ok(_) => spawned_workers += 1,
            Err(err) => {
                eprintln!(
                    "orca-terminal-host: failed to spawn worker thread pty-spawn-w{worker_idx}: {err}"
                );
            }
        }
    }
    if spawned_workers == 0 {
        eprintln!("orca-terminal-host: failed to spawn any PTY spawn worker threads; exiting");
        std::process::exit(1);
    }
    if spawned_workers < MAX_CONCURRENT_SPAWNS {
        eprintln!(
            "orca-terminal-host: started {spawned_workers}/{MAX_CONCURRENT_SPAWNS} PTY spawn worker threads"
        );
    }
}

fn dispatch_frame(state: &HostState, epoch: u64, frame: wire::Frame) -> LoopControl {
    if !state.hub.is_active_epoch(epoch) {
        return LoopControl::Detach;
    }
    match frame.kind {
        wire::KIND_CMD_WRITE => {
            if frame.payload.len() < 4 {
                return LoopControl::Continue;
            }
            let pty_id = u32::from_be_bytes([
                frame.payload[0],
                frame.payload[1],
                frame.payload[2],
                frame.payload[3],
            ]);
            let session = {
                let map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
                map.get(&pty_id).cloned()
            };
            if let Some(session) = session {
                let _ = session.write_raw(&frame.payload[4..]);
            }
        }
        wire::KIND_CMD_FENCED_WRITE => {
            if frame.payload.len() < 8 {
                return LoopControl::Continue;
            }
            let pty_id = u32::from_be_bytes([
                frame.payload[0],
                frame.payload[1],
                frame.payload[2],
                frame.payload[3],
            ]);
            let expected_fg_pgid = i32::from_be_bytes([
                frame.payload[4],
                frame.payload[5],
                frame.payload[6],
                frame.payload[7],
            ]);
            let session = {
                let map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
                map.get(&pty_id).cloned()
            };
            if let Some(session) = session {
                let _ = session.fenced_write(expected_fg_pgid, &frame.payload[8..]);
            }
        }
        wire::KIND_CMD_JSON => {
            let envelope: CommandEnvelope = match serde_json::from_slice(&frame.payload) {
                Ok(cmd) => cmd,
                Err(err) => {
                    if let Ok(raw) = serde_json::from_slice::<serde_json::Value>(&frame.payload) {
                        let id = raw.get("id").and_then(|v| v.as_u64());
                        state.hub.send_reply(
                            epoch,
                            id,
                            Err(format!("invalid command payload: {err}")),
                        );
                    }
                    return LoopControl::Continue;
                }
            };
            let id = envelope.id;
            match envelope.op {
                CommandOp::Hello { .. } => {
                    state
                        .hub
                        .send_reply(epoch, id, Err("already authenticated".to_string()));
                }
                CommandOp::Ping => {
                    state.hub.send_reply(
                        epoch,
                        id,
                        Ok(serde_json::json!({
                            "pong": true,
                            "protocol": PROTOCOL_VERSION,
                            "version": env!("CARGO_PKG_VERSION"),
                            "pid": std::process::id(),
                        })),
                    );
                }
                CommandOp::AssignHostJob { allow_breakaway } => {
                    let assigned =
                        process_inspect::assign_current_process_to_kill_on_close_job(allow_breakaway);
                    state
                        .hub
                        .send_reply(epoch, id, Ok(serde_json::json!({ "assigned": assigned })));
                }
                CommandOp::Spawn(mut req) => {
                    if let Some(meta) = &req.meta {
                        if meta.len() > pty_session::MAX_SESSION_META_BYTES {
                            state.hub.send_reply(
                                epoch,
                                id,
                                Err(format!(
                                    "session meta exceeds maximum {} bytes",
                                    pty_session::MAX_SESSION_META_BYTES
                                )),
                            );
                            return LoopControl::Continue;
                        }
                    }
                    if req.pty_id == 0 {
                        req.pty_id = state.next_pty_id.fetch_add(1, Ordering::AcqRel);
                    } else {
                        state
                            .next_pty_id
                            .fetch_max(req.pty_id.saturating_add(1), Ordering::AcqRel);
                    }
                    let pty_id = req.pty_id;
                    let enqueue_err: Option<String> = {
                        let map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
                        let (lock, cvar) = &*state.spawn_pool;
                        let mut pool = lock.lock().unwrap_or_else(|e| e.into_inner());
                        if map.contains_key(&pty_id) || pool.in_flight.contains_key(&pty_id) {
                            Some(format!("duplicate ptyId {pty_id}"))
                        } else if pool.queue.len() >= MAX_QUEUED_SPAWNS {
                            Some("PTY spawn queue full".to_string())
                        } else {
                            pool.in_flight.insert(
                                pty_id,
                                InFlightSpawn {
                                    queued: true,
                                    cancelled: false,
                                    dispose_reply_ids: Vec::new(),
                                },
                            );
                            pool.queue.push_back(QueuedSpawn { epoch, id, req });
                            cvar.notify_one();
                            None
                        }
                    };
                    if let Some(err) = enqueue_err {
                        state.hub.send_reply(epoch, id, Err(err));
                    }
                }
                CommandOp::Resize {
                    pty_id,
                    cols,
                    rows,
                    pixels,
                } => {
                    let session = {
                        let map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
                        map.get(&pty_id).cloned()
                    };
                    let res = match session {
                        Some(session) => session
                            .resize(cols, rows, pixels)
                            .map(|()| serde_json::json!({})),
                        None => Ok(serde_json::json!({})),
                    };
                    state.hub.send_reply(epoch, id, res);
                }
                CommandOp::Pause { pty_id } => {
                    let session = {
                        let map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
                        map.get(&pty_id).cloned()
                    };
                    if let Some(session) = session {
                        session.set_paused(true);
                    }
                    state.hub.send_reply(epoch, id, Ok(serde_json::json!({})));
                }
                CommandOp::Resume { pty_id } => {
                    let session = {
                        let map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
                        map.get(&pty_id).cloned()
                    };
                    if let Some(session) = session {
                        session.set_paused(false);
                    }
                    state.hub.send_reply(epoch, id, Ok(serde_json::json!({})));
                }
                CommandOp::Clear { pty_id } => {
                    let session = {
                        let map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
                        map.get(&pty_id).cloned()
                    };
                    if let Some(session) = session {
                        session.clear();
                    }
                    state.hub.send_reply(epoch, id, Ok(serde_json::json!({})));
                }
                CommandOp::Signal { pty_id, signal } => {
                    let session = {
                        let map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
                        map.get(&pty_id).cloned()
                    };
                    let res = match session {
                        Some(session) => session.signal(&signal).map(|()| serde_json::json!({})),
                        None => Ok(serde_json::json!({})),
                    };
                    state.hub.send_reply(epoch, id, res);
                }
                CommandOp::Kill { pty_id, signal } => {
                    let session = {
                        let map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
                        map.get(&pty_id).cloned()
                    };
                    if let Some(session) = session {
                        session.kill(signal.as_deref());
                    }
                    state.hub.send_reply(epoch, id, Ok(serde_json::json!({})));
                }
                CommandOp::TerminateJob { pty_id, shell_pid } => {
                    let session = {
                        let map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
                        map.get(&pty_id).cloned()
                    };
                    let terminated = session.is_some_and(|s| {
                        if let Some(expected_pid) = shell_pid {
                            if s.pid != Some(expected_pid) {
                                return false;
                            }
                        }
                        s.terminate_job()
                    });
                    state.hub.send_reply(
                        epoch,
                        id,
                        Ok(serde_json::json!({ "terminated": terminated })),
                    );
                }
                CommandOp::ListJobPids { pty_id } => {
                    let session = {
                        let map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
                        map.get(&pty_id).cloned()
                    };
                    let pids = session.and_then(|s| s.list_job_pids());
                    state
                        .hub
                        .send_reply(epoch, id, Ok(serde_json::json!({ "pids": pids })));
                }
                CommandOp::WriteToForeground {
                    pty_id,
                    expected_fg_pgid,
                    expected_leader,
                    data,
                } => {
                    let session = {
                        let map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
                        map.get(&pty_id).cloned()
                    };
                    let hub = Arc::clone(&state.hub);
                    let reply = move |result: Result<bool, String>| {
                        hub.send_reply(epoch, id, result.map(serde_json::Value::Bool));
                    };
                    if let Some(session) = session {
                        session.write_to_foreground(
                            expected_fg_pgid,
                            expected_leader,
                            data.into_bytes(),
                            Box::new(reply),
                        );
                    } else {
                        reply(Ok(false));
                    }
                }
                CommandOp::Inspect { pty_id } => {
                    let session = {
                        let map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
                        map.get(&pty_id).cloned()
                    };
                    let res = match session {
                        Some(session) => serde_json::to_value(session.inspect())
                            .map_err(|err| format!("serialize inspect: {err}")),
                        None => Ok(serde_json::json!({
                            "ptyId": pty_id,
                            "alive": false,
                        })),
                    };
                    state.hub.send_reply(epoch, id, res);
                }
                CommandOp::Dispose { pty_id } => {
                    enum DisposeAction {
                        Immediate(Option<Arc<PtySession>>),
                        CancelledQueued {
                            spawn_epoch: u64,
                            spawn_id: Option<u64>,
                            dispose_ids: Vec<(u64, Option<u64>)>,
                        },
                        DeferredToWorker,
                    }
                    let action = {
                        let mut map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
                        let (lock, _) = &*state.spawn_pool;
                        let mut pool = lock.lock().unwrap_or_else(|e| e.into_inner());
                        if let Some(flight) = pool.in_flight.get_mut(&pty_id) {
                            if flight.queued {
                                let mut removed_spawn = (epoch, None);
                                if let Some(pos) =
                                    pool.queue.iter().position(|q| q.req.pty_id == pty_id)
                                {
                                    if let Some(q) = pool.queue.remove(pos) {
                                        removed_spawn = (q.epoch, q.id);
                                    }
                                }
                                let mut dispose_ids = pool
                                    .in_flight
                                    .remove(&pty_id)
                                    .map(|f| f.dispose_reply_ids)
                                    .unwrap_or_default();
                                dispose_ids.push((epoch, id));
                                DisposeAction::CancelledQueued {
                                    spawn_epoch: removed_spawn.0,
                                    spawn_id: removed_spawn.1,
                                    dispose_ids,
                                }
                            } else {
                                flight.cancelled = true;
                                flight.dispose_reply_ids.push((epoch, id));
                                DisposeAction::DeferredToWorker
                            }
                        } else {
                            DisposeAction::Immediate(map.remove(&pty_id))
                        }
                    };
                    state.hub.clear_pending_for_pty(pty_id);
                    match action {
                        DisposeAction::Immediate(session) => {
                            if let Some(session) = session {
                                session.dispose();
                            }
                            state.hub.clear_pending_for_pty(pty_id);
                            state.hub.send_reply(epoch, id, Ok(serde_json::json!({})));
                        }
                        DisposeAction::CancelledQueued {
                            spawn_epoch,
                            spawn_id,
                            dispose_ids,
                        } => {
                            state
                                .hub
                                .send_reply(spawn_epoch, spawn_id, Err("spawn cancelled".to_string()));
                            for (dispose_epoch, dispose_id) in dispose_ids {
                                state
                                    .hub
                                    .send_reply(dispose_epoch, dispose_id, Ok(serde_json::json!({})));
                            }
                        }
                        DisposeAction::DeferredToWorker => {}
                    }
                }
                CommandOp::GetReplayBuffer { pty_id } => {
                    state.hub.get_replay_buffer(epoch, id, pty_id);
                }
                CommandOp::PrepareHandover { handover_id } => {
                    state.hub.prepare_handover(epoch, id, handover_id);
                }
                CommandOp::AbortHandover | CommandOp::ResumeStream => {
                    state.hub.flush_and_resume(epoch, id);
                }
                CommandOp::Detach => {
                    state.hub.detach_controller(epoch, id);
                    return LoopControl::Detach;
                }
                CommandOp::ShutdownIfIdle => {
                    if !state.hub.is_server() {
                        let is_idle = {
                            let map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
                            let (lock, _) = &*state.spawn_pool;
                            let pool = lock.lock().unwrap_or_else(|e| e.into_inner());
                            map.is_empty() && pool.in_flight.is_empty()
                        };
                        state
                            .hub
                            .send_reply(epoch, id, Ok(serde_json::json!({ "retiring": is_idle })));
                        if is_idle {
                            return LoopControl::Shutdown;
                        }
                    } else {
                        let (sessions_empty, in_flight_empty) = {
                            let map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
                            let (lock, _) = &*state.spawn_pool;
                            let pool = lock.lock().unwrap_or_else(|e| e.into_inner());
                            (map.is_empty(), pool.in_flight.is_empty())
                        };
                        if state.hub.try_begin_idle_shutdown(
                            sessions_empty,
                            in_flight_empty,
                            Some(epoch),
                            id,
                        ) {
                            return LoopControl::Shutdown;
                        }
                    }
                }
                CommandOp::Shutdown => {
                    close_and_drain_spawn_pool(&state.spawn_pool);
                    dispose_all_sessions(&state.sessions);
                    state
                        .hub
                        .send_reply(epoch, id, Ok(serde_json::json!({ "shuttingDown": true })));
                    state.hub.trigger_shutdown();
                    return LoopControl::Shutdown;
                }
            }
        }
        _ => {}
    }
    LoopControl::Continue
}

fn handle_server_connection(
    state: Arc<HostState>,
    expected_token: Arc<String>,
    mut conn: server::AcceptedConnection,
) {
    (conn.set_read_timeout)(Some(HELLO_TIMEOUT));
    let mut reader = BufReader::new(conn.reader);
    let first_frame = match wire::read_frame(&mut reader) {
        Ok(Some(frame)) => frame,
        _ => return,
    };
    if first_frame.kind != wire::KIND_CMD_JSON {
        return;
    }
    let envelope: CommandEnvelope = match serde_json::from_slice(&first_frame.payload) {
        Ok(env) => env,
        Err(_) => return,
    };
    let CommandOp::Hello {
        token,
        claim_controller,
        handover_id,
        start_buffered,
    } = envelope.op
    else {
        return;
    };
    if !constant_time_eq(token.as_bytes(), expected_token.as_bytes()) {
        if let Some(id) = envelope.id {
            let reply = serde_json::json!({ "id": id, "ok": false, "error": "unauthorized" });
            let _ = wire::write_json_frame(&mut conn.writer, &reply);
        }
        return;
    }

    let sessions_snapshot: Vec<pty_session::SessionSummary> = {
        let map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let mut summaries: Vec<_> = map.values().map(|s| s.summary()).collect();
        summaries.sort_by_key(|s| s.pty_id);
        summaries
    };
    let next_pty_id = state.next_pty_id.load(Ordering::Acquire);

    let epoch = match state.hub.register_controller(ControllerRegistration {
        claim_controller,
        handover_id,
        start_buffered,
        writer: conn.writer,
        cancel: conn.cancel,
        sessions_snapshot: &sessions_snapshot,
        next_pty_id,
        hello_id: envelope.id,
    }) {
        Ok(epoch) => epoch,
        Err(_) => return,
    };

    (conn.set_read_timeout)(None);

    while let Ok(Some(frame)) = wire::read_frame(&mut reader) {
        match dispatch_frame(&state, epoch, frame) {
            LoopControl::Continue => {}
            LoopControl::Detach => break,
            LoopControl::Shutdown => return,
        }
    }

    // Read before the hub lock: hub callers never hold the sessions lock across it.
    let live_pty_ids = {
        let map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
        map.keys().copied().collect()
    };
    state.hub.disconnect_epoch(epoch, live_pty_ids);
}

/// Disposes a crash orphan through the same path as a controller's dispose.
fn reap_crash_orphan(state: &HostState, pty_id: u32, ttl: Duration) {
    if !state.hub.commit_crash_orphan_reap(pty_id, ttl) {
        return;
    }
    let session = {
        let mut map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
        map.remove(&pty_id)
    };
    state.hub.clear_pending_for_pty(pty_id);
    if let Some(session) = session {
        session.dispose();
    }
    state.hub.clear_pending_for_pty(pty_id);
}

struct ServerCliConfig {
    endpoint: String,
    token_file: PathBuf,
    pid_file: Option<PathBuf>,
    idle_timeout: Duration,
    crash_orphan_ttl: Duration,
}

fn run_server(cfg: ServerCliConfig) {
    let expected_token = match read_token_file(&cfg.token_file) {
        Ok(tok) => Arc::new(tok),
        Err(err) => {
            eprintln!("orca-terminal-host: {err}");
            std::process::exit(1);
        }
    };
    let listener = match PlatformListener::bind(&cfg.endpoint) {
        Ok(listener) => listener,
        Err((code, err)) => {
            eprintln!("orca-terminal-host: {err}");
            std::process::exit(code);
        }
    };
    if let Some(pid_file) = &cfg.pid_file {
        if let Err(err) = write_pid_record(pid_file, &cfg.endpoint) {
            eprintln!("orca-terminal-host: {err}");
            listener.cleanup();
            std::process::exit(1);
        }
    }

    let shutdown_flag = Arc::new(AtomicBool::new(false));
    let shutdown_cvar = Arc::new((Mutex::new(false), Condvar::new()));
    let shutdown_wake = listener.wake_handle();
    let state = Arc::new(HostState {
        sessions: Arc::new(Mutex::new(HashMap::new())),
        spawn_pool: Arc::new((Mutex::new(SpawnPoolState::default()), Condvar::new())),
        hub: OutboundHub::new_server(
            Arc::clone(&shutdown_flag),
            Arc::clone(&shutdown_cvar),
            shutdown_wake,
        ),
        next_pty_id: AtomicU32::new(1),
    });

    start_spawn_workers(&state);

    let reaper_state = Arc::clone(&state);
    let reaper_flag = Arc::clone(&shutdown_flag);
    let reaper_cvar = Arc::clone(&shutdown_cvar);
    let idle_timeout = cfg.idle_timeout;
    let crash_orphan_ttl = cfg.crash_orphan_ttl;
    let _ = std::thread::Builder::new()
        .name("pty-host-reaper".to_string())
        .spawn(move || {
            let (lock, cvar) = &*reaper_cvar;
            loop {
                for pty_id in reaper_state.hub.due_crash_orphans(crash_orphan_ttl) {
                    reap_crash_orphan(&reaper_state, pty_id, crash_orphan_ttl);
                }
                let (sessions_empty, in_flight_empty) = {
                    let map = reaper_state.sessions.lock().unwrap_or_else(|e| e.into_inner());
                    let (plock, _) = &*reaper_state.spawn_pool;
                    let pool = plock.lock().unwrap_or_else(|e| e.into_inner());
                    (map.is_empty(), pool.in_flight.is_empty())
                };
                if reaper_state
                    .hub
                    .tick_idle_reaper(sessions_empty, in_flight_empty, idle_timeout)
                    || reaper_flag.load(Ordering::Acquire)
                {
                    return;
                }
                let guard = lock.lock().unwrap_or_else(|e| e.into_inner());
                if *guard {
                    return;
                }
                let _ = cvar.wait_timeout(guard, Duration::from_secs(1));
            }
        });

    while !shutdown_flag.load(Ordering::Acquire) {
        match listener.accept_poll(&shutdown_flag) {
            Ok(Some(conn)) => {
                let conn_state = Arc::clone(&state);
                let token_ref = Arc::clone(&expected_token);
                let _ = std::thread::Builder::new()
                    .name("pty-host-ctrl".to_string())
                    .spawn(move || {
                        handle_server_connection(conn_state, token_ref, conn);
                    });
            }
            Ok(None) => break,
            Err(_) => {
                if shutdown_flag.load(Ordering::Acquire) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }

    close_and_drain_spawn_pool(&state.spawn_pool);
    dispose_all_sessions(&state.sessions);
    listener.cleanup();
    if let Some(pid_file) = &cfg.pid_file {
        let _ = std::fs::remove_file(pid_file);
    }
}

fn main() {
    let mut kill_on_close_job_mode: Option<bool> = None;
    let mut listen_endpoint: Option<String> = None;
    let mut token_file: Option<PathBuf> = None;
    let mut pid_file: Option<PathBuf> = None;
    let mut idle_timeout_ms: u64 = DEFAULT_IDLE_TIMEOUT_MS;
    let mut crash_orphan_ttl_ms: u64 = DEFAULT_CRASH_ORPHAN_TTL_MS;

    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--version" | "-V" => {
                println!("orca-terminal-host {}", env!("CARGO_PKG_VERSION"));
                return;
            }
            "--kill-on-close-job" => kill_on_close_job_mode = Some(true),
            "--strict-kill-on-close-job" => kill_on_close_job_mode = Some(false),
            "--listen" => listen_endpoint = args.next(),
            "--token-file" => token_file = args.next().map(PathBuf::from),
            "--pid-file" => pid_file = args.next().map(PathBuf::from),
            "--idle-timeout-ms" => {
                if let Some(raw) = args.next() {
                    if let Ok(parsed) = raw.parse::<u64>() {
                        idle_timeout_ms = parsed.max(250);
                    }
                }
            }
            "--crash-orphan-ttl-ms" => {
                if let Some(raw) = args.next() {
                    if let Ok(parsed) = raw.parse::<u64>() {
                        crash_orphan_ttl_ms = parsed;
                    }
                }
            }
            _ => {}
        }
    }

    if let Some(allow_breakaway) = kill_on_close_job_mode {
        let assigned = process_inspect::assign_current_process_to_kill_on_close_job(allow_breakaway);
        if !allow_breakaway && !assigned {
            #[cfg(windows)]
            {
                eprintln!(
                    "orca-terminal-host: --strict-kill-on-close-job failed to assign Windows kill-on-close job object"
                );
                std::process::exit(1);
            }
        }
    }

    #[cfg(unix)]
    // SAFETY: ignoring SIGPIPE prevents a closed controller stream from aborting before cleanup.
    unsafe {
        libc::signal(libc::SIGPIPE, libc::SIG_IGN);
    }

    if let Some(endpoint) = listen_endpoint {
        let Some(token_path) = token_file else {
            eprintln!("orca-terminal-host: --listen requires --token-file");
            std::process::exit(1);
        };
        run_server(ServerCliConfig {
            endpoint,
            token_file: token_path,
            pid_file,
            idle_timeout: Duration::from_millis(idle_timeout_ms),
            crash_orphan_ttl: Duration::from_millis(crash_orphan_ttl_ms),
        });
        return;
    }

    let state = Arc::new(HostState {
        sessions: Arc::new(Mutex::new(HashMap::new())),
        spawn_pool: Arc::new((Mutex::new(SpawnPoolState::default()), Condvar::new())),
        hub: OutboundHub::new_stdio(),
        next_pty_id: AtomicU32::new(1),
    });

    start_spawn_workers(&state);

    let mut stdin_reader = BufReader::new(io::stdin());
    while let Ok(Some(frame)) = wire::read_frame(&mut stdin_reader) {
        match dispatch_frame(&state, 0, frame) {
            LoopControl::Continue => {}
            LoopControl::Detach | LoopControl::Shutdown => return,
        }
    }

    close_and_drain_spawn_pool(&state.spawn_pool);
    dispose_all_sessions(&state.sessions);
}
