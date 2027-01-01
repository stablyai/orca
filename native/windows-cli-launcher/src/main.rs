//! Launches the Orca CLI by running the packaged Electron binary as Node.
//!
//! Why a native binary rather than the `.cmd` alone: `cmd.exe` reparses `%*` and
//! executes or truncates embedded newlines, so orchestration message bodies
//! cannot survive it (#8374). `orca.cmd` refuses those subcommands and defers
//! here.
//!
//! Why not a managed assembly: a small freshly-compiled MSIL image in a
//! user-writable directory that mutates environment variables and proxies a
//! child process is the shape antivirus MSIL heuristics are trained on, and it
//! was flagged as exactly that across several vendors (#23383).
//!
//! On a Windows server host, orcad copies this binary into its profile and
//! writes `orca-launcher.cfg` beside it; that file selects the server mode.

use std::env;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{exit, Command};

const SERVER_CONFIG_FILENAME: &str = "orca-launcher.cfg";

#[cfg(windows)]
mod administrator_status;
#[cfg(windows)]
mod host_memory_status;

fn main() {
    #[cfg(windows)]
    administrator_status::run_if_requested();
    #[cfg(windows)]
    host_memory_status::run_if_requested();
    let launcher = match env::current_exe() {
        Ok(path) => path,
        Err(error) => fail(&format!("Unable to start the Orca CLI: {error}")),
    };
    run_heavy_command_alias(&launcher);
    if let Some(config) = launcher
        .parent()
        .map(|directory| directory.join(SERVER_CONFIG_FILENAME))
        .filter(|config| config.is_file())
    {
        run_server_cli(&config);
    }

    let Some(resources_directory) = launcher.parent().and_then(Path::parent) else {
        fail(&format!(
            "Unable to locate Orca.exe next to \"{}\"",
            launcher.display()
        ))
    };
    let Some(app_directory) = resources_directory.parent() else {
        fail(&format!(
            "Unable to locate Orca.exe next to \"{}\"",
            resources_directory.display()
        ))
    };

    let electron_path = app_directory.join("Orca.exe");
    if !electron_path.is_file() {
        fail(&format!(
            "Unable to locate Orca.exe next to \"{}\"",
            resources_directory.display()
        ));
    }

    let cli_path: PathBuf = resources_directory
        .join("app.asar.unpacked")
        .join("out")
        .join("cli")
        .join("index.js");
    if !cli_path.is_file() {
        fail(&format!(
            "Unable to locate the Orca CLI entrypoint at \"{}\"",
            cli_path.display()
        ));
    }

    // Preserve duplicate PATH/Path entries by inheriting this process’s environment verbatim; an explicit map broke #12046.
    move_environment_variable("NODE_OPTIONS", "ORCA_NODE_OPTIONS");
    move_environment_variable(
        "NODE_REPL_EXTERNAL_MODULE",
        "ORCA_NODE_REPL_EXTERNAL_MODULE",
    );
    env::set_var("ORCA_WINDOWS_PACKAGED_CLI_LAUNCHER", "1");
    let requested_command = env::var("ORCA_CLI_COMMAND").unwrap_or_default();
    env::set_var(
        "ORCA_CLI_COMMAND",
        if requested_command == "orca-ide" {
            "orca-ide"
        } else {
            "orca"
        },
    );

    if let Some(bun_aot_path) = resolve_desktop_bun_aot_runtime(resources_directory) {
        for name in ["ELECTRON_RUN_AS_NODE", "BUN_BE_BUN", "BUN_OPTIONS"] {
            env::remove_var(name);
        }
        // The runtime lives in the profile, so it cannot find the app's resources by itself.
        env::set_var("ORCA_CLI_ELECTRON_EXECUTABLE", &electron_path);
        env::set_var(
            "ORCA_CLI_APP_ROOT",
            resources_directory.join("app.asar.unpacked"),
        );
        env::set_var("ORCA_APP_RESOURCES_PATH", resources_directory);
        run_cli_with_prefix(
            &bun_aot_path,
            &[OsString::from("--orca-internal-child")],
            Path::new("cli"),
        );
    }

    env::set_var("ELECTRON_RUN_AS_NODE", "1");
    run_cli(&electron_path, &cli_path)
}

fn should_use_electron_only_cli() -> bool {
    let mut args = env::args_os().skip(1);
    let Some(first) = args.next() else {
        return false;
    };
    let Some(first_str) = first.to_str() else {
        return false;
    };
    let electron_only_head =
        matches!(first_str, "open" | "serve" | "profile") || first_str.starts_with('-');
    if !electron_only_head {
        return false;
    }
    args.next().is_some() || !matches!(first_str, "--version" | "-v" | "--help")
}

fn read_packaged_version(package_json_path: &Path) -> Option<String> {
    let contents = fs::read_to_string(package_json_path).ok()?;
    for line in contents.lines() {
        let Some((_, after_key)) = line.split_once("\"version\"") else {
            continue;
        };
        let after_colon = after_key.trim_start().strip_prefix(':')?.trim_start();
        let rest = after_colon.strip_prefix('"')?;
        let end = rest.find('"')?;
        let version = &rest[..end];
        if !version.is_empty()
            && !version.contains("..")
            && version
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'+' | b'-'))
        {
            return Some(version.to_string());
        }
        return None;
    }
    None
}

fn resolve_desktop_bun_aot_runtime(resources_directory: &Path) -> Option<PathBuf> {
    if env::var_os("ORCA_DISABLE_BUN_AOT_RUNTIME").as_deref() == Some(OsStr::new("1"))
        || should_use_electron_only_cli()
    {
        return None;
    }
    let mut user_data_candidates = Vec::new();
    if let Some(custom) = env::var_os("ORCA_USER_DATA_PATH").filter(|v| !v.is_empty()) {
        user_data_candidates.push(PathBuf::from(custom));
    }
    if let Some(appdata) = env::var_os("APPDATA").filter(|v| !v.is_empty()) {
        let base = PathBuf::from(appdata);
        user_data_candidates.push(base.join("Orca"));
        user_data_candidates.push(base.join("orca"));
    }
    let mut roots = user_data_candidates
        .into_iter()
        .map(|path| path.join("runtime").join("bun-aot"))
        .skip_while(|root| !root.is_dir())
        .peekable();
    roots.peek()?;
    let version = read_packaged_version(
        &resources_directory
            .join("app.asar.unpacked")
            .join("out")
            .join("package.json"),
    )?;
    let bundled_runtime = resources_directory
        .join("runtime")
        .join("bun-aot")
        .join("orca-runtime.exe");
    // Never a downloaded copy from the profile: only the one inside the installer is signed.
    let enabled = roots.any(|root| root.join(&version).join(".cli-enabled").is_file());
    (enabled && bundled_runtime.is_file()).then_some(bundled_runtime)
}

/// The server mode: the pinned Node runs the active slot's CLI under the
/// server's profile, as the POSIX launcher does.
fn run_server_cli(config_path: &Path) -> ! {
    let config = fs::read_to_string(config_path).unwrap_or_else(|error| {
        fail(&format!(
            "Unable to read the Orca CLI configuration at \"{}\": {error}",
            config_path.display()
        ))
    });
    let node_path = PathBuf::from(config_value(&config, "node", config_path));
    let cli_path = PathBuf::from(config_value(&config, "cli", config_path));
    let user_data_path = config_value(&config, "user-data", config_path);
    let runtime_kind = optional_config_value(&config, "runtime");
    if !node_path.is_file() {
        fail(&format!(
            "Unable to locate \"{}\"; reconnect to the Orca server to refresh the CLI",
            node_path.display()
        ));
    }
    if runtime_kind != Some("bun-aot") && !cli_path.is_file() {
        fail(&format!(
            "Unable to locate \"{}\"; reconnect to the Orca server to refresh the CLI",
            cli_path.display()
        ));
    }
    env::set_var("ORCA_USER_DATA_PATH", user_data_path);
    for name in [
        "BUN_OPTIONS",
        "NODE_OPTIONS",
        "NODE_REPL_EXTERNAL_MODULE",
        "ELECTRON_RUN_AS_NODE",
        // A server started by the desktop's `orca serve` inherits this marker, which would make
        // orchestration demand a bare `orca` resume command.
        "ORCA_WINDOWS_PACKAGED_CLI_LAUNCHER",
    ] {
        env::remove_var(name);
    }
    if runtime_kind == Some("bun-aot") {
        env::remove_var("BUN_BE_BUN");
        run_cli_with_prefix(
            &node_path,
            &[OsString::from("--orca-internal-child")],
            Path::new("cli"),
        )
    } else if runtime_kind == Some("bun-compiled") {
        env::set_var("BUN_BE_BUN", "1");
        // Block BUN_BE_BUN interpreter mode from autoloading cwd bunfig.toml preloads or .env files.
        // Use create_new so concurrent first-run invocations never race with ERROR_SHARING_VIOLATION.
        let empty_config = config_path.with_file_name("bunfig.empty.toml");
        if let Err(error) = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&empty_config)
        {
            if error.kind() != std::io::ErrorKind::AlreadyExists {
                fail(&format!(
                    "Unable to initialize empty Bun config at \"{}\": {error}",
                    empty_config.display()
                ));
            }
        }
        let mut config_flag = OsString::from("--config=");
        config_flag.push(empty_config.as_os_str());
        run_cli_with_prefix(
            &node_path,
            &[config_flag, OsString::from("--no-env-file")],
            &cli_path,
        )
    } else {
        env::remove_var("BUN_BE_BUN");
        run_cli(&node_path, &cli_path)
    }
}

fn run_heavy_command_alias(launcher: &Path) {
    let Some(stem) = launcher.file_stem().and_then(|name| name.to_str()) else {
        return;
    };
    let config_path = launcher.with_file_name(format!("{stem}.heavy.cfg"));
    if !config_path.is_file() {
        return;
    }
    let config = fs::read_to_string(&config_path)
        .unwrap_or_else(|error| fail(&format!("Unable to read Orca command wrapper: {error}")));
    let cli = config_value(&config, "cli", &config_path);
    let fallback = PathBuf::from(config_value(&config, "real", &config_path));
    let real = optional_config_value(&config, "command")
        .and_then(resolve_heavy_command)
        .or_else(|| is_heavy_command_executable(&fallback).then_some(fallback))
        .unwrap_or_else(|| fail("Orca: the wrapped command is no longer available"));
    let args: Vec<_> = env::args_os().skip(1).collect();
    let light_node = stem == "node"
        && !args.iter().any(|arg| {
            let value = arg.to_string_lossy().replace('\\', "/");
            [
                "vitest", "jest", "/tsc", "pnpm.cjs", "npm-cli.js", "npx-cli.js", "eslint",
                "oxlint", "webpack", "rollup", "next", "pyright",
            ]
            .iter()
            .any(|part| value.contains(part))
        });
    let light_python = (stem == "python" || stem == "python3")
        && !args.iter().any(|arg| {
            let value = arg.to_string_lossy();
            value.contains("pytest")
                || value.contains("unittest")
                || value.contains("pip")
                || value.contains("pyright")
        });
    let batch = real
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            extension.eq_ignore_ascii_case("cmd") || extension.eq_ignore_ascii_case("bat")
        });
    let mut command = if (light_node || light_python) && !batch {
        Command::new(&real)
    } else {
        let mut command = Command::new(cli);
        command.args(["work", "wrap", "--"]).arg(&real);
        command
    };
    match command.args(args).status() {
        Ok(status) => exit(status.code().unwrap_or(1)),
        Err(error) => fail(&format!("Unable to start command through Orca: {error}")),
    }
}

fn resolve_heavy_command(name: &str) -> Option<PathBuf> {
    let paths = env::var_os("PATH")?;
    let extensions = env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string());
    for directory in env::split_paths(&paths) {
        if directory.to_string_lossy().to_ascii_lowercase().contains("heavy-command-shims") {
            continue;
        }
        let directory = if directory.as_os_str().is_empty() {
            PathBuf::from(".")
        } else {
            directory
        };
        for extension in extensions.split(';').filter(|extension| {
            matches!(extension.to_ascii_lowercase().as_str(), ".com" | ".exe" | ".bat" | ".cmd")
        }) {
            let candidate = directory.join(format!("{name}{extension}"));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn is_heavy_command_executable(path: &Path) -> bool {
    path.is_absolute()
        && path.is_file()
        && !path.to_string_lossy().to_ascii_lowercase().contains("heavy-command-shims")
        && path.extension().and_then(|extension| extension.to_str()).is_some_and(|extension| {
            matches!(extension.to_ascii_lowercase().as_str(), "com" | "exe" | "bat" | "cmd")
        })
}

fn optional_config_value<'a>(config: &'a str, key: &str) -> Option<&'a str> {
    config.lines().find_map(|line| {
        line.split_once('=')
            .filter(|(name, value)| *name == key && !value.is_empty())
            .map(|(_, value)| value)
    })
}

fn config_value<'a>(config: &'a str, key: &str, config_path: &Path) -> &'a str {
    optional_config_value(config, key).unwrap_or_else(|| {
        fail(&format!(
            "The Orca CLI configuration at \"{}\" has no {key}",
            config_path.display()
        ))
    })
}

fn run_cli(program: &Path, cli_path: &Path) -> ! {
    run_cli_with_prefix(program, &[], cli_path)
}

fn run_cli_with_prefix(program: &Path, prefix_args: &[OsString], cli_path: &Path) -> ! {
    // Each argument stays its own argv entry, so a body holding newlines reaches
    // the CLI intact.
    let mut command = Command::new(program);
    command
        .args(prefix_args)
        .arg(cli_path)
        .args(env::args_os().skip(1));

    match command.status() {
        Ok(status) => exit(status.code().unwrap_or(1)),
        Err(error) => fail(&format!("Unable to start the Orca CLI: {error}")),
    }
}

fn move_environment_variable(source_name: &str, target_name: &str) {
    match env::var_os(source_name) {
        // A missing source clears the target, so a stale value cannot leak in.
        None => env::remove_var(target_name),
        Some(value) => {
            env::remove_var(source_name);
            env::set_var(target_name, value);
        }
    }
}

fn fail(message: &str) -> ! {
    eprintln!("{message}");
    exit(1)
}
