mod process_inspect;
mod pty_session;
mod windows_conpty;
mod wire;

use pty_session::{DataCallback, EventCallback, HostEvent, PtySession, SpawnRequest};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{self, BufReader, BufWriter, Stdout};
use std::sync::{Arc, Mutex};

const PROTOCOL_VERSION: &str = "pty-bridge-v1";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommandEnvelope {
    id: Option<u64>,
    #[serde(flatten)]
    op: CommandOp,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum CommandOp {
    Ping,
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
    for arg in std::env::args().skip(1) {
        if arg == "--version" || arg == "-V" {
            println!("orca-terminal-host {}", env!("CARGO_PKG_VERSION"));
            return;
        }
    }

    #[cfg(unix)]
    // SAFETY: ignoring SIGPIPE prevents a closed parent stdout pipe from aborting before cleanup.
    unsafe {
        libc::signal(libc::SIGPIPE, libc::SIG_IGN);
    }

    let sessions: Arc<Mutex<HashMap<u32, Arc<PtySession>>>> =
        Arc::new(Mutex::new(HashMap::new()));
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

    let on_exit_cleanup: Arc<dyn Fn(u32) + Send + Sync> = {
        let sessions_ref = Arc::clone(&sessions);
        Arc::new(move |pty_id: u32| {
            let mut map = sessions_ref.lock().unwrap_or_else(|e| e.into_inner());
            map.remove(&pty_id);
        })
    };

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
                    CommandOp::Spawn(req) => {
                        let pty_id = req.pty_id;
                        let duplicate = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.contains_key(&pty_id)
                        };
                        if duplicate {
                            send_reply(&out, id, Err(format!("duplicate ptyId {pty_id}")));
                            continue;
                        }
                        let spawn_res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                            PtySession::spawn(
                                req,
                                Arc::clone(&emit_data),
                                Arc::clone(&emit_event),
                                Arc::clone(&on_exit_cleanup),
                            )
                        }))
                        .unwrap_or_else(|_| Err("PTY spawn panicked unexpectedly".to_string()));
                        match spawn_res {
                            Ok((session, info, pending_io)) => {
                                {
                                    let mut map =
                                        sessions.lock().unwrap_or_else(|e| e.into_inner());
                                    map.insert(pty_id, Arc::clone(&session));
                                }
                                let payload = serde_json::to_value(info)
                                    .map_err(|err| format!("serialize spawn response: {err}"));
                                send_reply(&out, id, payload);
                                session.start_io(pending_io);
                            }
                            Err(err) => send_reply(&out, id, Err(err)),
                        }
                    }
                    CommandOp::Resize { pty_id, cols, rows } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.get(&pty_id).cloned()
                        };
                        let res = match session {
                            Some(session) => session.resize(cols, rows).map(|()| serde_json::json!({})),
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
                    CommandOp::TerminateJob { pty_id } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.get(&pty_id).cloned()
                        };
                        let terminated = session.is_some_and(|s| s.terminate_job());
                        send_reply(&out, id, Ok(serde_json::json!({ "terminated": terminated })));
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
                        let session = {
                            let mut map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.remove(&pty_id)
                        };
                        if let Some(session) = session {
                            session.dispose();
                        }
                        send_reply(&out, id, Ok(serde_json::json!({})));
                    }
                    CommandOp::Shutdown => {
                        dispose_all_sessions(&sessions);
                        send_reply(&out, id, Ok(serde_json::json!({ "shuttingDown": true })));
                        return;
                    }
                }
            }
            _ => {}
        }
    }

    dispose_all_sessions(&sessions);
}
