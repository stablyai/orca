//! Lets the hook copy that Orca's Claude plugin runs leave an event to the copy in settings.json.
//! Same rule as src/main/claude/hooks/claude-hook-plugin-guard.ts.

use std::path::{Path, PathBuf};

const PLUGIN_NAME: &str = "orca-status-hooks";
const PERMISSION_PLUGIN_NAME: &str = "orca-permission-hooks";
const ENCODED_HOOK: &str = "-EncodedCommand JABQAHIAbwBnAHIAZQBzAHMAUAByAGUAZgBlAHIAZQBuAGMAZQA9";

/// Only a plugin's hooks get CLAUDE_PLUGIN_ROOT, so every other copy skips the settings read.
pub fn stands_down(lookup: impl Fn(&str) -> String, read_file: impl Fn(&Path) -> Vec<u8>) -> bool {
    let plugin_root = lookup("CLAUDE_PLUGIN_ROOT");
    let permission_plugin = plugin_root.ends_with(PERMISSION_PLUGIN_NAME);
    if !permission_plugin && !plugin_root.ends_with(PLUGIN_NAME) {
        return false;
    }
    // Orca removed the plugin, but a session that loaded it still runs its hook.
    if permission_plugin
        && read_file(&Path::new(&plugin_root).join("hooks").join("hooks.json")).is_empty()
    {
        return true;
    }
    let config_dir = match lookup("CLAUDE_CONFIG_DIR") {
        dir if dir.is_empty() => PathBuf::from(lookup("USERPROFILE")).join(".claude"),
        dir => PathBuf::from(dir),
    };
    let settings = read_file(&config_dir.join("settings.json"));
    let settings = String::from_utf8_lossy(&settings);
    if permission_plugin {
        permission_hooks(&settings).any(has_orca_hook)
    } else {
        has_orca_hook(&settings)
    }
}

/// The text of each `"PermissionRequest": [...]` list, without a JSON crate.
fn permission_hooks(settings: &str) -> impl Iterator<Item = &str> {
    const KEY: &str = "\"PermissionRequest\"";
    settings.match_indices(KEY).filter_map(|(at, _)| {
        let value = settings[at + KEY.len()..].trim_start().strip_prefix(':')?;
        json_list(value.trim_start())
    })
}

/// The list `text` starts with, up to its closing bracket; brackets inside strings don't count.
fn json_list(text: &str) -> Option<&str> {
    if !text.starts_with('[') {
        return None;
    }
    let (mut depth, mut in_string, mut escaped) = (0usize, false, false);
    for (at, byte) in text.bytes().enumerate() {
        match byte {
            _ if escaped => escaped = false,
            b'\\' => escaped = in_string,
            b'"' => in_string = !in_string,
            b'[' if !in_string => depth += 1,
            b']' if !in_string => {
                depth -= 1;
                if depth == 0 {
                    return Some(&text[..at]);
                }
            }
            _ => {}
        }
    }
    None
}

/// CLAUDE_MANAGED_HOOK_COMMAND_PATTERN in
/// src/shared/agent-hook-listener/providers/claude/claude-hook-plugin.ts, without a regex crate.
fn has_orca_hook(settings: &str) -> bool {
    settings.contains("orca-agent-hook.exe")
        || settings.match_indices(".orca").any(|(at, folder)| {
            after_separator(&settings[at + folder.len()..], "agent-hooks")
                .and_then(|rest| after_separator(rest, "claude-hook."))
                .is_some()
        })
        || settings.match_indices(ENCODED_HOOK).any(|(at, _)| {
            // `${SYSTEMROOT-}/System32` is a branch of Orca's statusLine, not a hook.
            settings[..at]
                .rsplit('}')
                .next()
                .and_then(|command| command.rfind("/System32/"))
                .is_some_and(|system32| system32 > 0)
        })
}

/// What follows `name` after one separator character, or two when JSON escapes a backslash.
fn after_separator<'a>(text: &'a str, name: &str) -> Option<&'a str> {
    let mut rest = text.chars();
    (0..2).find_map(|_| {
        rest.next()?;
        rest.as_str().strip_prefix(name)
    })
}

#[cfg(test)]
mod tests {
    use super::{stands_down, ENCODED_HOOK};
    use std::path::Path;

    fn plugin_copy(name: &str) -> String {
        match name {
            "CLAUDE_PLUGIN_ROOT" => {
                r"C:\Users\u\AppData\Roaming\orca\claude-hook-plugin\orca-status-hooks"
            }
            "USERPROFILE" => "home",
            _ => "",
        }
        .into()
    }

    #[test]
    fn plugin_copy_stands_down_only_while_settings_run_orcas_hook() {
        let encoded = format!(
            r#""command": "C:/Windows/System32/x/powershell.exe -NoProfile {ENCODED_HOOK}AA""#
        );
        for settings in [
            r#"{"command": "C:\\Users\\u\\.orca\\agent-hooks\\orca-agent-hook.exe"}"#,
            r#"{"command": "C:/Users/u/.orca/agent-hooks/claude-hook.cmd"}"#,
            r#"{"command": "C:\\Users\\u\\.orca\\agent-hooks\\claude-hook.cmd"}"#,
            encoded.as_str(),
        ] {
            assert!(stands_down(plugin_copy, |_| settings.into()), "{settings}");
        }
        let status_line = format!(
            r#"{{"command": "\"${{SYSTEMROOT-}}/System32/x/powershell.exe\" {ENCODED_HOOK}AA"}}"#
        );
        for settings in [
            "",
            "{}",
            r#"{"statusLine": {"command": "C:\\Users\\u\\.orca\\agent-hooks\\claude-statusline.cmd"}}"#,
            r#"{"command": "C:\\tools\\claude-hook.cmd"}"#,
            status_line.as_str(),
        ] {
            assert!(!stands_down(plugin_copy, |_| settings.into()), "{settings}");
        }
    }

    #[test]
    fn permission_plugin_copy_stands_down_only_while_settings_ask_for_approvals() {
        const ORCA: &str = r#""command": "C:\\Users\\u\\.orca\\agent-hooks\\orca-agent-hook.exe""#;
        const USER: &str = r#""command": "echo ]} \"PermissionRequest\": [", "args": ["a]"]"#;
        let plugin = |name: &str| match name {
            "CLAUDE_PLUGIN_ROOT" => "/data/claude-hook-plugin/orca-permission-hooks".into(),
            _ => plugin_copy(name),
        };
        let settles = |settings: &str, published: bool| {
            stands_down(plugin, |path| match path.ends_with("settings.json") {
                true => settings.into(),
                false => if published { "{}" } else { "" }.into(),
            })
        };
        let hooks = |approval: &str| {
            format!(
                r#"{{"hooks": {{"Stop": [{{"hooks": [{{{ORCA}}}]}}],
                "PermissionRequest" : [{{"hooks": [{{{USER}}}], "matcher": "*"}}{approval}],
                "PostToolUse": [{{"hooks": [{{{ORCA}}}]}}]}}}}"#
            )
        };
        let with_orca = hooks(&format!(r#", {{"matcher": "*", "hooks": [{{{ORCA}}}]}}"#));
        assert!(settles(&with_orca, true));
        assert!(!settles(&hooks(""), true));
        assert!(!settles("", true));
        assert!(settles("", false));
    }

    #[test]
    fn plugin_copy_reads_the_settings_claude_reads() {
        let reads = |config_dir: &'static str, expected: &Path| {
            let lookup = |name: &str| match name {
                "CLAUDE_CONFIG_DIR" => config_dir.into(),
                _ => plugin_copy(name),
            };
            stands_down(lookup, |path| {
                assert_eq!(path, expected);
                Vec::new()
            });
        };
        reads("", &Path::new("home").join(".claude").join("settings.json"));
        reads("work", &Path::new("work").join("settings.json"));
    }

    #[test]
    fn settings_copy_never_reads_settings_or_stands_down() {
        let read = |_: &Path| -> Vec<u8> { panic!("settings read outside the plugin copy") };
        assert!(!stands_down(|_| String::new(), read));
        let other_plugin = |name: &str| {
            if name == "CLAUDE_PLUGIN_ROOT" {
                "/p/other"
            } else {
                ""
            }
            .into()
        };
        assert!(!stands_down(other_plugin, read));
    }
}
