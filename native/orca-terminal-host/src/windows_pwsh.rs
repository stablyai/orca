//! PowerShell 7+ lookup for requests that still name `pwsh.exe` or "auto"; current main sends an
//! absolute path, but older apps and other clients send bare names.

const POWERSHELL_FAMILY: [&str; 4] = ["powershell.exe", "powershell", "pwsh.exe", "pwsh"];

pub fn shell_base_name(shell: &str) -> String {
    shell
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(shell)
        .to_ascii_lowercase()
}

pub fn is_powershell_family(shell: &str) -> bool {
    POWERSHELL_FAMILY.contains(&shell_base_name(shell).as_str())
}

const INBOX_POWERSHELL: &str = "System32\\WindowsPowerShell\\v1.0\\powershell.exe";

/// Inbox Windows PowerShell by absolute path, retried when a PowerShell-family spawn fails, so a
/// missing or blocked pwsh (or a custom powershell.exe) still opens a tab. A bare name could pick
/// the same custom powershell.exe from PATH again.
pub fn powershell_spawn_fallback(shell: &str, system_root: Option<&str>) -> Option<String> {
    let inbox = join(system_root.unwrap_or("C:\\Windows"), INBOX_POWERSHELL);
    let normalized = shell.replace('/', "\\");
    let already_inbox = normalized
        .to_ascii_lowercase()
        .ends_with(&format!("\\{}", INBOX_POWERSHELL.to_ascii_lowercase()));
    (is_powershell_family(shell) && !already_inbox).then_some(inbox)
}

/// Filesystem and environment reads, injectable so the search order is testable off Windows.
pub struct PwshProbe<'a> {
    pub getenv: &'a dyn Fn(&str) -> Option<String>,
    pub list_dir: &'a dyn Fn(&str) -> Vec<String>,
    pub is_file: &'a dyn Fn(&str) -> bool,
}

fn join(dir: &str, name: &str) -> String {
    format!("{}\\{}", dir.trim_end_matches(['\\', '/']), name)
}

/// `<N>-preview` install folder holding the candidate exe; other path parts (e.g. a user name) don't count.
fn is_preview_install(candidate: &str) -> bool {
    candidate
        .rsplit(['\\', '/'])
        .nth(1)
        .map(str::to_ascii_lowercase)
        .and_then(|dir| dir.strip_suffix("-preview").map(|d| d.parse::<u32>().is_ok()))
        .unwrap_or(false)
}

/// `<root>\<major>[-preview]\pwsh.exe` across roots: stable before preview, then highest major;
/// ties keep root order.
fn versioned_candidates(roots: &[String], probe: &PwshProbe) -> Vec<String> {
    let mut installs: Vec<(bool, u32, String)> = Vec::new();
    for root in roots {
        for name in (probe.list_dir)(root) {
            let lower = name.to_ascii_lowercase();
            let (digits, preview) = match lower.strip_suffix("-preview") {
                Some(digits) => (digits, true),
                None => (lower.as_str(), false),
            };
            if let Ok(major) = digits.parse::<u32>() {
                installs.push((preview, major, join(&join(root, &name), "pwsh.exe")));
            }
        }
    }
    installs.sort_by_key(|(preview, major, _)| (*preview, std::cmp::Reverse(*major)));
    installs.into_iter().map(|(_, _, path)| path).collect()
}

/// Store alias stubs fail ConPTY CreateProcessW, so PATH entries in WindowsApps are skipped.
fn is_app_execution_alias_dir(dir: &str) -> bool {
    dir.to_ascii_lowercase()
        .replace('/', "\\")
        .contains("\\microsoft\\windowsapps")
}

fn path_candidates(paths: &[Option<String>]) -> Vec<String> {
    paths
        .iter()
        .flatten()
        .flat_map(|value| value.split(';'))
        .map(|part| part.trim().trim_matches('"'))
        // Relative PATH entries enable repo-local shell hijacking; accept only absolute directories.
        .filter(|dir| {
            let bytes = dir.as_bytes();
            bytes.len() >= 3 && bytes[1] == b':' && matches!(bytes[2], b'\\' | b'/')
                || dir.starts_with("\\\\")
        })
        .filter(|dir| !is_app_execution_alias_dir(dir))
        .map(|dir| join(dir, "pwsh.exe"))
        .collect()
}

/// Program Files (highest major), per-user MSI, then PATH (the terminal's, then this process's).
pub fn find_pwsh_with(terminal_path: Option<&str>, probe: &PwshProbe) -> Option<String> {
    let program_files: Vec<String> = ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"]
        .iter()
        .filter_map(|name| (probe.getenv)(name))
        .map(|root| join(&root, "PowerShell"))
        .fold(Vec::new(), |mut roots, root| {
            if !roots.iter().any(|r: &String| r.eq_ignore_ascii_case(&root)) {
                roots.push(root);
            }
            roots
        });
    let per_user: Vec<String> = (probe.getenv)("LOCALAPPDATA")
        .map(|dir| join(&join(&dir, "Microsoft"), "PowerShell"))
        .into_iter()
        .collect();
    let paths = [terminal_path.map(str::to_string), (probe.getenv)("PATH")];
    let (preview, stable): (Vec<String>, Vec<String>) = versioned_candidates(&program_files, probe)
        .into_iter()
        .chain(versioned_candidates(&per_user, probe))
        .chain(path_candidates(&paths))
        .partition(|candidate| is_preview_install(candidate));
    stable
        .into_iter()
        .chain(preview)
        .find(|candidate| (probe.is_file)(candidate))
}

#[cfg_attr(unix, allow(dead_code))]
pub fn find_installed_pwsh(terminal_path: Option<&str>) -> Option<String> {
    let getenv = |name: &str| std::env::var(name).ok().filter(|v| !v.is_empty());
    let list_dir = |dir: &str| {
        std::fs::read_dir(dir)
            .map(|entries| {
                entries
                    .flatten()
                    .filter_map(|entry| entry.file_name().into_string().ok())
                    .collect()
            })
            .unwrap_or_default()
    };
    let is_file = |path: &str| std::fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() > 0);
    find_pwsh_with(
        terminal_path,
        &PwshProbe {
            getenv: &getenv,
            list_dir: &list_dir,
            is_file: &is_file,
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn find(
        env: &[(&str, &str)],
        dirs: &[(&str, &[&str])],
        files: &[&str],
        terminal_path: Option<&str>,
    ) -> Option<String> {
        let env: HashMap<String, String> = env
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        let dirs: HashMap<String, Vec<String>> = dirs
            .iter()
            .map(|(d, names)| (d.to_string(), names.iter().map(|n| n.to_string()).collect()))
            .collect();
        let getenv = |name: &str| env.get(name).cloned();
        let list_dir = |dir: &str| dirs.get(dir).cloned().unwrap_or_default();
        let is_file = |path: &str| files.contains(&path);
        find_pwsh_with(
            terminal_path,
            &PwshProbe {
                getenv: &getenv,
                list_dir: &list_dir,
                is_file: &is_file,
            },
        )
    }

    #[test]
    fn program_files_highest_stable_major_beats_path_and_preview() {
        let found = find(
            &[
                ("ProgramW6432", r"C:\Program Files"),
                ("ProgramFiles(x86)", r"C:\Program Files (x86)"),
            ],
            &[
                (r"C:\Program Files\PowerShell", &["7", "8-preview"]),
                (r"C:\Program Files (x86)\PowerShell", &["8"]),
            ],
            &[
                r"C:\Program Files\PowerShell\7\pwsh.exe",
                r"C:\Program Files (x86)\PowerShell\8\pwsh.exe",
                r"C:\tools\pwsh.exe",
            ],
            Some(r"C:\tools"),
        );
        assert_eq!(
            found.as_deref(),
            Some(r"C:\Program Files (x86)\PowerShell\8\pwsh.exe")
        );
    }

    #[test]
    fn preview_installs_are_found_only_after_every_stable_one() {
        let pf = r"C:\Program Files\PowerShell";
        let preview = r"C:\Program Files\PowerShell\8-preview\pwsh.exe";
        let per_user = r"C:\Users\u\AppData\Local\Microsoft\PowerShell\7\pwsh.exe";
        let env = [
            ("ProgramW6432", r"C:\Program Files"),
            ("LOCALAPPDATA", r"C:\Users\u\AppData\Local"),
        ];
        let dirs: [(&str, &[&str]); 2] = [
            (pf, &["8-preview"]),
            (r"C:\Users\u\AppData\Local\Microsoft\PowerShell", &["7"]),
        ];
        assert_eq!(find(&env, &dirs, &[preview, per_user], None).as_deref(), Some(per_user));
        assert_eq!(find(&env, &dirs, &[preview], None).as_deref(), Some(preview));

        // Only the install folder marks a preview, not a "-preview" elsewhere in the path.
        let user_dir = r"C:\Users\u-preview\tools";
        let stable_on_path = r"C:\Users\u-preview\tools\pwsh.exe";
        assert_eq!(
            find(&env, &dirs, &[preview, stable_on_path], Some(user_dir)).as_deref(),
            Some(stable_on_path)
        );
    }

    #[test]
    fn path_search_prefers_terminal_path_and_skips_store_aliases_and_relative_dirs() {
        let local_apps = r"C:\Users\u\AppData\Local\Microsoft\WindowsApps";
        let found = find(
            &[("PATH", r"C:\stale")],
            &[],
            &[
                &format!(r"{local_apps}\pwsh.exe"),
                r"repo\pwsh.exe",
                r"C:\fresh\pwsh.exe",
                r"C:\stale\pwsh.exe",
            ],
            Some(&format!(r"{local_apps};repo;C:\fresh")),
        );
        assert_eq!(found.as_deref(), Some(r"C:\fresh\pwsh.exe"));
        assert_eq!(find(&[], &[], &[], Some(local_apps)), None);
    }

    #[test]
    fn spawn_fallback_retries_absolute_inbox_powershell_for_any_other_powershell() {
        let inbox = r"D:\Win\System32\WindowsPowerShell\v1.0\powershell.exe";
        let fallback = |shell: &str| powershell_spawn_fallback(shell, Some(r"D:\Win"));
        assert_eq!(fallback(r"C:\Program Files\PowerShell\7\pwsh.exe").as_deref(), Some(inbox));
        assert_eq!(fallback("pwsh.exe").as_deref(), Some(inbox));
        // A bare name or custom path may be a non-inbox powershell.exe found on PATH.
        assert_eq!(fallback("powershell.exe").as_deref(), Some(inbox));
        assert_eq!(fallback(r"C:\custom\powershell.exe").as_deref(), Some(inbox));
        assert_eq!(fallback(inbox), None);
        assert_eq!(fallback("cmd.exe"), None);
        assert_eq!(fallback(r"C:\Program Files\Git\bin\bash.exe"), None);
        assert_eq!(
            powershell_spawn_fallback("pwsh.exe", None).as_deref(),
            Some(r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe")
        );
    }
}
