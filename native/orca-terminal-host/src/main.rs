mod process_inspect;
mod pty_session;
#[cfg(unix)]
mod unix_pty;
mod windows_conpty;
mod wire;

use pty_session::{DataCallback, EventCallback, HostEvent, PtySession, SpawnRequest};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::io::{self, BufReader, BufWriter, Stdout};
use std::sync::{Arc, Condvar, Mutex};

const PROTOCOL_VERSION: &str = "pty-bridge-v1";
const MAX_CONCURRENT_SPAWNS: usize = 8;
const MAX_QUEUED_SPAWNS: usize = 64;

struct QueuedSpawn {
    id: Option<u64>,
    req: SpawnRequest,
}

#[derive(Default)]
struct InFlightSpawn {
    queued: bool,
    cancelled: bool,
    dispose_reply_ids: Vec<Option<u64>>,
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
    Dispose {
        pty_id: u32,
    },
    Shutdown,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CommandReply {
    id: u64,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    payload: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn send_reply(
    out: &Arc<Mutex<BufWriter<Stdout>>>,
    id: Option<u64>,
    result: Result<serde_json::Value, String>,
) {
    let Some(id) = id else {
        return;
    };
    let reply = match result {
        Ok(payload) => CommandReply {
            id,
            ok: true,
            payload: Some(payload),
            error: None,
        },
        Err(error) => CommandReply {
            id,
            ok: false,
            payload: None,
            error: Some(error),
        },
    };
    let mut guard = out.lock().unwrap_or_else(|e| e.into_inner());
    let _ = wire::write_json_frame(&mut *guard, &reply);
}

fn finish_in_flight_dispose(
    sessions: &Arc<Mutex<HashMap<u32, Arc<PtySession>>>>,
    lock: &Mutex<SpawnPoolState>,
    cvar: &Condvar,
    out: &Arc<Mutex<BufWriter<Stdout>>>,
    pty_id: u32,
    session_to_remove: Option<&Arc<PtySession>>,
    spawn_error_reply: Option<(Option<u64>, String)>,
) {
    if let Some((spawn_id, err)) = spawn_error_reply {
        send_reply(out, spawn_id, Err(err));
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
        for dispose_id in dispose_ids {
            send_reply(out, dispose_id, Ok(serde_json::json!({})));
        }
    }
}

fn close_and_drain_spawn_pool(spawn_pool: &Arc<(Mutex<SpawnPoolState>, Condvar)>) {
    let (lock, cvar) = &**spawn_pool;
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(1_000);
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

fn main() {
    let mut kill_on_close_job_mode: Option<bool> = None;
    for arg in std::env::args().skip(1) {
        if arg == "--version" || arg == "-V" {
            println!("orca-terminal-host {}", env!("CARGO_PKG_VERSION"));
            return;
        }
        if arg == "--kill-on-close-job" {
            kill_on_close_job_mode = Some(true);
        } else if arg == "--strict-kill-on-close-job" {
            kill_on_close_job_mode = Some(false);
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
    // SAFETY: ignoring SIGPIPE prevents a closed parent stdout pipe from aborting before cleanup.
    unsafe {
        libc::signal(libc::SIGPIPE, libc::SIG_IGN);
    }

    let sessions: Arc<Mutex<HashMap<u32, Arc<PtySession>>>> = Arc::new(Mutex::new(HashMap::new()));
    let spawn_pool: Arc<(Mutex<SpawnPoolState>, Condvar)> =
        Arc::new((Mutex::new(SpawnPoolState::default()), Condvar::new()));
    let out: Arc<Mutex<BufWriter<Stdout>>> = Arc::new(Mutex::new(BufWriter::new(io::stdout())));

    let emit_data: DataCallback = {
        let out_ref = Arc::clone(&out);
        Arc::new(move |pty_id: u32, fg_pgid: i32, bytes: &[u8]| {
            let mut guard = out_ref.lock().unwrap_or_else(|e| e.into_inner());
            let _ = wire::write_data_frame(&mut *guard, pty_id, fg_pgid, bytes);
        })
    };

    let emit_event: EventCallback = {
        let out_ref = Arc::clone(&out);
        Arc::new(move |event: HostEvent| {
            let mut guard = out_ref.lock().unwrap_or_else(|e| e.into_inner());
            let _ = wire::write_json_frame(&mut *guard, &event);
        })
    };

    let on_exit_cleanup: Arc<dyn Fn(u32, usize) + Send + Sync> = {
        let sessions_ref = Arc::clone(&sessions);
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
        let sessions_ref = Arc::clone(&sessions);
        let pool_ref = Arc::clone(&spawn_pool);
        let out_ref = Arc::clone(&out);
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
                            dispose_ids: Vec<Option<u64>>,
                        },
                    }

                    // Atomically publish OR mark retiring under the same lock order as CommandOp::Dispose.
                    let outcome = {
                        let mut map = sessions_ref.lock().unwrap_or_else(|e| e.into_inner());
                        let mut pool = lock.lock().unwrap_or_else(|e| e.into_inner());
                        let is_cancelled =
                            pool.closed || pool.in_flight.get(&pty_id).is_none_or(|f| f.cancelled);
                        if is_cancelled {
                            // Keep `in_flight[pty_id]` alive until dispose cleanup finishes so repeated
                            // Dispose calls also wait for cleanup before receiving OK.
                            SpawnCommit::Cancelled(spawn_res.ok().map(|(s, _, io)| (io, s)))
                        } else {
                            match spawn_res {
                                Ok((session, info, pending_io)) => {
                                    // Keep `in_flight[pty_id]` alive until start_io() runs so any concurrent
                                    // Dispose waits until pty-read is draining before ClosePseudoConsole.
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
                                &out_ref,
                                pty_id,
                                None,
                                Some((id, "spawn cancelled".to_string())),
                            );
                        }
                        SpawnCommit::Published {
                            pending_io,
                            session,
                            info,
                        } => {
                            let payload = serde_json::to_value(info)
                                .map_err(|err| format!("serialize spawn response: {err}"));
                            send_reply(&out_ref, id, payload);
                            let cancelled_during_reply = {
                                let pool = lock.lock().unwrap_or_else(|e| e.into_inner());
                                pool.closed
                                    || pool.in_flight.get(&pty_id).is_some_and(|f| f.cancelled)
                            };
                            if cancelled_during_reply {
                                // Dispose before starting pty-wait so a fast Windows launcher
                                // cannot exit and release its non-kill-on-close job first.
                                session.dispose_cancelled_spawn(pending_io);
                                finish_in_flight_dispose(
                                    &sessions_ref,
                                    lock,
                                    cvar,
                                    &out_ref,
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
                                    // Keep `in_flight[pty_id]` and `sessions[pty_id]` intact while
                                    // disposing so concurrent Dispose/Shutdown calls wait and cover it.
                                    session.dispose();
                                    finish_in_flight_dispose(
                                        &sessions_ref,
                                        lock,
                                        cvar,
                                        &out_ref,
                                        pty_id,
                                        Some(&session),
                                        None,
                                    );
                                }
                            }
                        }
                        SpawnCommit::Failed { err, dispose_ids } => {
                            send_reply(&out_ref, id, Err(err));
                            for dispose_id in dispose_ids {
                                send_reply(&out_ref, dispose_id, Ok(serde_json::json!({})));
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

    let mut stdin_reader = BufReader::new(io::stdin());

    loop {
        let frame = match wire::read_frame(&mut stdin_reader) {
            Ok(Some(frame)) => frame,
            Ok(None) => break,
            Err(_) => break,
        };

        match frame.kind {
            wire::KIND_CMD_WRITE => {
                if frame.payload.len() < 4 {
                    continue;
                }
                let pty_id = u32::from_be_bytes([
                    frame.payload[0],
                    frame.payload[1],
                    frame.payload[2],
                    frame.payload[3],
                ]);
                let session = {
                    let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                    map.get(&pty_id).cloned()
                };
                if let Some(session) = session {
                    let _ = session.write_raw(&frame.payload[4..]);
                }
            }
            wire::KIND_CMD_FENCED_WRITE => {
                if frame.payload.len() < 8 {
                    continue;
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
                    let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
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
                        if let Ok(raw) = serde_json::from_slice::<serde_json::Value>(&frame.payload)
                        {
                            let id = raw.get("id").and_then(|v| v.as_u64());
                            send_reply(&out, id, Err(format!("invalid command payload: {err}")));
                        }
                        continue;
                    }
                };
                let id = envelope.id;
                match envelope.op {
                    CommandOp::Ping => {
                        send_reply(
                            &out,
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
                            process_inspect::assign_current_process_to_kill_on_close_job(
                                allow_breakaway,
                            );
                        send_reply(
                            &out,
                            id,
                            Ok(serde_json::json!({ "assigned": assigned })),
                        );
                    }
                    CommandOp::Spawn(req) => {
                        let pty_id = req.pty_id;
                        let enqueue_err: Option<String> = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            let (lock, cvar) = &*spawn_pool;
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
                                pool.queue.push_back(QueuedSpawn { id, req });
                                cvar.notify_one();
                                None
                            }
                        };
                        if let Some(err) = enqueue_err {
                            send_reply(&out, id, Err(err));
                        }
                    }
                    CommandOp::Resize { pty_id, cols, rows } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.get(&pty_id).cloned()
                        };
                        let res = match session {
                            Some(session) => {
                                session.resize(cols, rows).map(|()| serde_json::json!({}))
                            }
                            None => Ok(serde_json::json!({})),
                        };
                        send_reply(&out, id, res);
                    }
                    CommandOp::Pause { pty_id } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.get(&pty_id).cloned()
                        };
                        if let Some(session) = session {
                            session.set_paused(true);
                        }
                        send_reply(&out, id, Ok(serde_json::json!({})));
                    }
                    CommandOp::Resume { pty_id } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.get(&pty_id).cloned()
                        };
                        if let Some(session) = session {
                            session.set_paused(false);
                        }
                        send_reply(&out, id, Ok(serde_json::json!({})));
                    }
                    CommandOp::Clear { pty_id } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.get(&pty_id).cloned()
                        };
                        if let Some(session) = session {
                            session.clear();
                        }
                        send_reply(&out, id, Ok(serde_json::json!({})));
                    }
                    CommandOp::Signal { pty_id, signal } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.get(&pty_id).cloned()
                        };
                        let res = match session {
                            Some(session) => {
                                session.signal(&signal).map(|()| serde_json::json!({}))
                            }
                            None => Ok(serde_json::json!({})),
                        };
                        send_reply(&out, id, res);
                    }
                    CommandOp::Kill { pty_id, signal } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.get(&pty_id).cloned()
                        };
                        if let Some(session) = session {
                            session.kill(signal.as_deref());
                        }
                        send_reply(&out, id, Ok(serde_json::json!({})));
                    }
                    CommandOp::TerminateJob { pty_id, shell_pid } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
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
                        send_reply(
                            &out,
                            id,
                            Ok(serde_json::json!({ "terminated": terminated })),
                        );
                    }
                    CommandOp::ListJobPids { pty_id } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.get(&pty_id).cloned()
                        };
                        let pids = session.and_then(|s| s.list_job_pids());
                        send_reply(&out, id, Ok(serde_json::json!({ "pids": pids })));
                    }
                    CommandOp::Inspect { pty_id } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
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
                        send_reply(&out, id, res);
                    }
                    CommandOp::Dispose { pty_id } => {
                        enum DisposeAction {
                            Immediate(Option<Arc<PtySession>>),
                            CancelledQueued {
                                spawn_id: Option<u64>,
                                dispose_ids: Vec<Option<u64>>,
                            },
                            DeferredToWorker,
                        }
                        let action = {
                            let mut map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            let (lock, _) = &*spawn_pool;
                            let mut pool = lock.lock().unwrap_or_else(|e| e.into_inner());
                            if let Some(flight) = pool.in_flight.get_mut(&pty_id) {
                                if flight.queued {
                                    let mut removed_spawn_id = None;
                                    if let Some(pos) =
                                        pool.queue.iter().position(|q| q.req.pty_id == pty_id)
                                    {
                                        removed_spawn_id =
                                            pool.queue.remove(pos).and_then(|q| q.id);
                                    }
                                    let mut dispose_ids = pool
                                        .in_flight
                                        .remove(&pty_id)
                                        .map(|f| f.dispose_reply_ids)
                                        .unwrap_or_default();
                                    dispose_ids.push(id);
                                    DisposeAction::CancelledQueued {
                                        spawn_id: removed_spawn_id,
                                        dispose_ids,
                                    }
                                } else {
                                    flight.cancelled = true;
                                    flight.dispose_reply_ids.push(id);
                                    DisposeAction::DeferredToWorker
                                }
                            } else {
                                DisposeAction::Immediate(map.remove(&pty_id))
                            }
                        };
                        match action {
                            DisposeAction::Immediate(session) => {
                                if let Some(session) = session {
                                    session.dispose();
                                }
                                send_reply(&out, id, Ok(serde_json::json!({})));
                            }
                            DisposeAction::CancelledQueued {
                                spawn_id,
                                dispose_ids,
                            } => {
                                send_reply(&out, spawn_id, Err("spawn cancelled".to_string()));
                                for dispose_id in dispose_ids {
                                    send_reply(&out, dispose_id, Ok(serde_json::json!({})));
                                }
                            }
                            DisposeAction::DeferredToWorker => {}
                        }
                    }
                    CommandOp::Shutdown => {
                        close_and_drain_spawn_pool(&spawn_pool);
                        dispose_all_sessions(&sessions);
                        send_reply(&out, id, Ok(serde_json::json!({ "shuttingDown": true })));
                        return;
                    }
                }
            }
            _ => {}
        }
    }

    close_and_drain_spawn_pool(&spawn_pool);
    dispose_all_sessions(&sessions);
}
