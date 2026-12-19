//! Elevated install/uninstall. The service binary is copied under Program Files so a non-admin cannot swap what runs as SYSTEM.

use super::{SERVICE_DISPLAY_NAME, SERVICE_NAME};
use std::ffi::OsString;
use std::path::PathBuf;
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};
use windows_service::service::{
    ServiceAccess, ServiceErrorControl, ServiceInfo, ServiceStartType, ServiceState, ServiceType,
};
use windows_service::service_manager::{ServiceManager, ServiceManagerAccess};

const SAS_POLICY_KEY: &str = r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System";
const SAS_POLICY_VALUE: &str = "SoftwareSASGeneration";
const MARKER_KEY: &str = r"HKLM\SOFTWARE\Topo\DesktopAgent";
const MARKER_VALUE: &str = "SetSoftwareSAS";
const STOP_TIMEOUT: Duration = Duration::from_secs(15);

pub fn install() -> Result<(), String> {
    let manager = admin_manager()?;
    stop_if_running(&manager);
    let target = installed_binary()?;
    if let Some(dir) = target.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    }
    let source = std::env::current_exe().map_err(|e| e.to_string())?;
    copy_with_retry(&source, &target)?;
    let info = ServiceInfo {
        name: OsString::from(SERVICE_NAME),
        display_name: OsString::from(SERVICE_DISPLAY_NAME),
        service_type: ServiceType::OWN_PROCESS,
        start_type: ServiceStartType::AutoStart,
        error_control: ServiceErrorControl::Normal,
        executable_path: target,
        launch_arguments: vec![OsString::from("service-run")],
        dependencies: vec![],
        account_name: None,
        account_password: None,
    };
    let access = ServiceAccess::CHANGE_CONFIG | ServiceAccess::START | ServiceAccess::QUERY_STATUS;
    let service = match manager.open_service(SERVICE_NAME, access) {
        Ok(service) => {
            service.change_config(&info).map_err(|e| e.to_string())?;
            service
        }
        Err(_) => manager
            .create_service(&info, access)
            .map_err(|e| format!("create service: {e}"))?,
    };
    let _ = service.set_description(
        "Lets Topo show and control this PC's lock screen and UAC prompts for your paired devices.",
    );
    enable_software_sas();
    service
        .start::<&str>(&[])
        .map_err(|e| format!("start service: {e}"))
}

pub fn uninstall() -> Result<(), String> {
    let manager = admin_manager()?;
    stop_if_running(&manager);
    if let Ok(service) = manager.open_service(SERVICE_NAME, ServiceAccess::DELETE) {
        service
            .delete()
            .map_err(|e| format!("delete service: {e}"))?;
    }
    restore_software_sas();
    if let Ok(target) = installed_binary() {
        if let Some(dir) = target.parent() {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
    Ok(())
}

pub fn status() -> Result<serde_json::Value, String> {
    let manager = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT)
        .map_err(|e| e.to_string())?;
    let service = manager
        .open_service(SERVICE_NAME, ServiceAccess::QUERY_STATUS)
        .ok();
    let running = service
        .as_ref()
        .and_then(|s| s.query_status().ok())
        .is_some_and(|s| s.current_state == ServiceState::Running);
    let installed_version = service.as_ref().and_then(|_| {
        let output = Command::new(installed_binary().ok()?)
            .arg("version")
            .output()
            .ok()?;
        Some(String::from_utf8_lossy(&output.stdout).trim().to_string())
    });
    Ok(serde_json::json!({
        "installed": service.is_some(),
        "running": running,
        "installedVersion": installed_version,
        "version": env!("CARGO_PKG_VERSION"),
    }))
}

fn admin_manager() -> Result<ServiceManager, String> {
    ServiceManager::local_computer(
        None::<&str>,
        ServiceManagerAccess::CONNECT | ServiceManagerAccess::CREATE_SERVICE,
    )
    .map_err(|_| "administrator rights are required".to_string())
}

fn installed_binary() -> Result<PathBuf, String> {
    let program_files =
        std::env::var_os("ProgramFiles").ok_or("ProgramFiles is not set".to_string())?;
    Ok(PathBuf::from(program_files)
        .join("Topo Desktop Agent")
        .join("topo-desktop-agent.exe"))
}

fn stop_if_running(manager: &ServiceManager) {
    let Ok(service) = manager.open_service(
        SERVICE_NAME,
        ServiceAccess::STOP | ServiceAccess::QUERY_STATUS,
    ) else {
        return;
    };
    let _ = service.stop();
    let started = Instant::now();
    while started.elapsed() < STOP_TIMEOUT {
        match service.query_status() {
            Ok(status) if status.current_state != ServiceState::Stopped => {
                thread::sleep(Duration::from_millis(200))
            }
            _ => return,
        }
    }
}

fn copy_with_retry(source: &std::path::Path, target: &std::path::Path) -> Result<(), String> {
    if source == target {
        return Ok(());
    }
    let mut last = String::new();
    for _ in 0..20 {
        match std::fs::copy(source, target) {
            Ok(_) => return Ok(()),
            Err(error) => last = error.to_string(),
        }
        // The old service process may still hold the file for a moment after stopping.
        thread::sleep(Duration::from_millis(250));
    }
    Err(format!("copy agent to {}: {last}", target.display()))
}

fn reg(args: &[&str]) -> Option<String> {
    let system_root = std::env::var_os("SystemRoot")?;
    let output = Command::new(PathBuf::from(system_root).join("System32").join("reg.exe"))
        .args(args)
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Ctrl+Alt+Del from a service needs SoftwareSASGeneration ≥ 1; we only set it when it was off and remember that.
fn enable_software_sas() {
    let current = reg(&["query", SAS_POLICY_KEY, "/v", SAS_POLICY_VALUE]);
    let enabled = current
        .as_deref()
        .is_some_and(|out| !out.trim_end().ends_with("0x0"));
    if enabled {
        return;
    }
    let set = reg(&[
        "add",
        SAS_POLICY_KEY,
        "/v",
        SAS_POLICY_VALUE,
        "/t",
        "REG_DWORD",
        "/d",
        "1",
        "/f",
    ]);
    if set.is_some() {
        let _ = reg(&[
            "add",
            MARKER_KEY,
            "/v",
            MARKER_VALUE,
            "/t",
            "REG_DWORD",
            "/d",
            "1",
            "/f",
        ]);
    }
}

fn restore_software_sas() {
    if reg(&["query", MARKER_KEY, "/v", MARKER_VALUE]).is_some() {
        let _ = reg(&["delete", SAS_POLICY_KEY, "/v", SAS_POLICY_VALUE, "/f"]);
        let _ = reg(&["delete", MARKER_KEY, "/f"]);
    }
}
