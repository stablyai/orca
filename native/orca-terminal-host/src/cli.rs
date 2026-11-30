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

        let mut i = 0;
        while i < argv.len() {
            match argv[i].as_str() {
                "--socket" if i + 1 < argv.len() => {
                    socket_path = argv[i + 1].clone();
                    i += 2;
                }
                "--token" if i + 1 < argv.len() => {
                    token_path = argv[i + 1].clone();
                    i += 2;
                }
                "--pid-record" if i + 1 < argv.len() => {
                    pid_path = Some(argv[i + 1].clone());
                    i += 2;
                }
                "--launch-nonce" if i + 1 < argv.len() => {
                    launch_nonce = Some(argv[i + 1].clone());
                    i += 2;
                }
                "--entry-path" if i + 1 < argv.len() => {
                    entry_path = Some(argv[i + 1].clone());
                    i += 2;
                }
                "--app-version" if i + 1 < argv.len() => {
                    app_version = Some(argv[i + 1].clone());
                    i += 2;
                }
                "--spawner-exec-path" if i + 1 < argv.len() => {
                    spawner_exec_path = Some(argv[i + 1].clone());
                    i += 2;
                }
                "--log-file" | "--spawn-admission" if i + 1 < argv.len() => {
                    i += 2;
                }
                "--login-session-watch" | "--fresh-daemon-scope" => {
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
        })
    }
}
