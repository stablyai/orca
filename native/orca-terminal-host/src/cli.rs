use std::env;

#[derive(Debug, Clone)]
pub struct DaemonArgs {
    pub socket_path: String,
    pub token_path: String,
    pub pid_path: Option<String>,
    pub launch_nonce: Option<String>,
    pub entry_path: Option<String>,
    pub app_version: Option<String>,
    pub spawner_exec_path: Option<String>,
    pub spawn_admission_enforce: bool,
    pub login_session_watch: bool,
    pub fresh_daemon_scope: bool,
}

impl DaemonArgs {
    pub fn parse_from_env() -> Result<Self, String> {
        let args: Vec<String> = env::args().skip(1).collect();
        Self::parse(&args)
    }

    pub fn parse(argv: &[String]) -> Result<Self, String> {
        let mut socket_path = String::new();
        let mut token_path = String::new();
        let mut pid_path = None;
        let mut launch_nonce = None;
        let mut entry_path = None;
        let mut app_version = None;
        let mut spawner_exec_path = None;
        let mut spawn_admission_enforce = false;
        let mut login_session_watch = false;
        let mut fresh_daemon_scope = false;

        let mut i = 0;
        while i < argv.len() {
            let flag = argv[i].as_str();
            match flag {
                "--socket"
                | "--token"
                | "--pid-record"
                | "--launch-nonce"
                | "--entry-path"
                | "--app-version"
                | "--spawner-exec-path"
                | "--log-file"
                | "--spawn-admission" => {
                    if i + 1 >= argv.len() {
                        return Err(format!("Missing value for {flag}"));
                    }
                    let val = argv[i + 1].clone();
                    match flag {
                        "--socket" => socket_path = val,
                        "--token" => token_path = val,
                        "--pid-record" => pid_path = Some(val),
                        "--launch-nonce" => launch_nonce = Some(val),
                        "--entry-path" => entry_path = Some(val),
                        "--app-version" => app_version = Some(val),
                        "--spawner-exec-path" => spawner_exec_path = Some(val),
                        "--spawn-admission" => spawn_admission_enforce = val == "enforce",
                        _ => {}
                    }
                    i += 2;
                }
                "--login-session-watch" => {
                    login_session_watch = true;
                    i += 1;
                }
                "--fresh-daemon-scope" => {
                    fresh_daemon_scope = true;
                    i += 1;
                }
                _ => {
                    i += 1;
                }
            }
        }

        if socket_path.is_empty() || token_path.is_empty() {
            return Err(
                "Usage: orca-terminal-host --socket <path> --token <path> [--log-file <path>]"
                    .into(),
            );
        }
        if pid_path.is_some() != launch_nonce.is_some() {
            return Err(
                "Daemon PID record path and launch nonce must be provided together".into(),
            );
        }

        Ok(Self {
            socket_path,
            token_path,
            pid_path,
            launch_nonce,
            entry_path,
            app_version,
            spawner_exec_path,
            spawn_admission_enforce,
            login_session_watch,
            fresh_daemon_scope,
        })
    }
}
