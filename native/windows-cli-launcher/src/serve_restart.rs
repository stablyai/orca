//! Wait outside the NSIS install tree. Only the updater in Electron starts an installer.
use serde_json::Value;
use std::ffi::OsStr;
use std::fs;
use std::io::{self, Read};
use std::os::windows::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::time::{Duration, Instant};

pub const RESTART_ENV: &str = "ORCA_WINDOWS_SERVE_RESTART";
const RESUME_PID_ENV: &str = "ORCA_WINDOWS_SERVE_RESUME_PID";
const ERROR_SHARING_VIOLATION: i32 = 32;

fn json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

// installApplicationFiles writes the uninstaller last, after extracting the entire app.
fn installed(app: &Path, target: &str) -> bool {
    let Ok(_uninstaller) = fs::OpenOptions::new()
        .read(true)
        .share_mode(1) // FILE_SHARE_READ: extraction/rollback must not be writing it.
        .open(app.join("Uninstall Orca.exe"))
    else {
        return false;
    };
    json(&app.join("resources/app.asar.unpacked/out/package.json"))
        .is_some_and(|stamp| stamp["version"].as_str() == Some(target))
}

fn wait_for_readiness(mut child: Child, path: &Path, request: &Value) -> String {
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        if json(path).as_ref() != Some(request) {
            // The new supervisor settled or superseded this exact request.
            std::process::exit(0);
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                return format!("Updated Orca CLI exited before readiness ({status}).")
            }
            Err(error) => return format!("Could not observe the updated Orca CLI: {error}"),
            Ok(None) => {}
        }
        if Instant::now() >= deadline {
            return "Updated Orca CLI did not confirm server readiness.".into();
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

pub fn run_if_requested() {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(OsStr::new("--orca-wait-for-serve-update")) {
        return;
    }
    let (Some(app), Some(profile)) = (args.next(), args.next()) else {
        crate::fail("Missing serve restart arguments");
    };
    let app = PathBuf::from(app);
    let profile = PathBuf::from(profile);
    if !app.is_absolute() || !profile.is_absolute() {
        crate::fail("Expected absolute serve restart paths");
    }
    // EOF also releases the helper when NSIS has to terminate the original CLI.
    let mut input = String::new();
    io::stdin()
        .take(32)
        .read_to_string(&mut input)
        .unwrap_or_else(|e| crate::fail(&e.to_string()));
    let pid = input.parse::<u32>().unwrap_or(0);
    let path = profile.join("serve-update-handoff.json");
    let mut state = json(&path).unwrap_or(Value::Null);
    let target = state["targetVersion"].as_str().unwrap_or_default();
    if pid == 0
        || target.is_empty()
        || state["phase"] != "install-requested"
        || state["schemaVersion"] != 1
        || state["servingPid"] != pid
        || state["fromVersion"] == target
    {
        std::process::exit(0);
    }
    // Concurrent CLI starts can resume the same request; exactly one waiter may relaunch it.
    let _owner = match fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(0)
        .custom_flags(0x04000000) // FILE_FLAG_DELETE_ON_CLOSE
        .open(profile.join(format!("serve-update-{pid}.lock")))
    {
        Ok(owner) => owner,
        Err(error) if error.raw_os_error() == Some(ERROR_SHARING_VIOLATION) => {
            std::process::exit(0)
        }
        Err(error) => crate::fail(&format!("Could not claim the serve restart: {error}")),
    };
    let deadline = Instant::now() + Duration::from_secs(300);
    let reason = loop {
        if json(&path).as_ref() != Some(&state) {
            std::process::exit(0);
        }
        if installed(&app, target) {
            // The new CLI owns the IPC readiness check and any subsequent update.
            match Command::new(app.join("Orca.exe"))
                .arg(app.join("resources/app.asar.unpacked/out/cli/index.js"))
                .args(args)
                .env("ELECTRON_RUN_AS_NODE", "1")
                // This handoff came from Electron, even if the installer changes the default host.
                .env("ORCA_SERVE_RUNTIME", "electron")
                .env("ORCA_USER_DATA_PATH", &profile)
                .env(RESUME_PID_ENV, pid.to_string())
                .current_dir(&profile)
                .spawn()
            {
                Ok(child) => break wait_for_readiness(child, &path, &state),
                Err(error) => break format!("Could not start the updated Orca CLI: {error}"),
            }
        }
        if Instant::now() >= deadline {
            break format!("Timed out waiting for Orca {target} to finish installing.");
        }
        std::thread::sleep(Duration::from_millis(250));
    };
    if json(&path).as_ref() == Some(&state) {
        state["phase"] = "failed".into();
        state["reason"] = reason.clone().into();
        let temp = path.with_extension(format!("{}.tmp", std::process::id()));
        if fs::write(&temp, state.to_string()).is_ok() {
            let _ = fs::rename(temp, path);
        }
    }
    crate::fail(&reason);
}
