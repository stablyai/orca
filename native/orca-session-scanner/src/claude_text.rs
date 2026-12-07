use regex::Regex;
use serde_json::Value;
use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::LazyLock;

pub fn whitespace(c: char) -> bool {
    matches!(c, '\u{0009}'..='\u{000d}' | ' ' | '\u{00a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

// Mirrors TOKEN_BOUNDARY and FOLDED_DIACRITIC in session-search-message-rows.ts.
pub fn token_boundary(c: char) -> bool {
    static TOKEN_CHAR: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"[\p{L}\p{N}\p{Co}_.\-/+]").unwrap());
    static FOLDED_DIACRITIC: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"[\x{0300}-\x{0304}\x{0306}-\x{030c}\x{030f}\x{0311}\x{031b}\x{0323}-\x{0328}\x{032d}-\x{032e}\x{0330}-\x{0331}]").unwrap()
    });
    let mut buf = [0; 4];
    let text = c.encode_utf8(&mut buf);
    c.len_utf16() == 1 && !TOKEN_CHAR.is_match(text) && !FOLDED_DIACRITIC.is_match(text)
}

pub fn trim(value: &str) -> &str {
    value.trim_matches(whitespace)
}

pub fn field(value: &Value) -> Option<&str> {
    value.as_str().map(trim).filter(|text| !text.is_empty())
}

pub fn cut(text: &str, limit: usize) -> &str {
    let mut remaining = limit;
    for (offset, c) in text.char_indices() {
        if c.len_utf16() > remaining {
            return &text[..offset];
        }
        remaining -= c.len_utf16();
    }
    text
}

fn starts(text: &str, prefix: &str) -> bool {
    text.as_bytes()
        .get(..prefix.len())
        .is_some_and(|part| part.eq_ignore_ascii_case(prefix.as_bytes()))
}

fn hidden_end(text: &str) -> Option<usize> {
    let tag_text = text.strip_prefix('<')?;
    for name in [
        "system-reminder",
        "codex_internal_context",
        "goal_context",
        "current_datetime",
    ] {
        if !starts(tag_text, name)
            || !tag_text[name.len()..]
                .chars()
                .next()
                .is_none_or(|c| c == '>' || whitespace(c))
        {
            continue;
        }
        let tail = &tag_text[name.len()..];
        let Some(open_end) = cut(tail, 512).find('>') else {
            return Some(text.len());
        };
        let body = &tail[open_end + 1..];
        let close = format!("</{name}>");
        return Some(
            body.char_indices()
                .take(256 * 1024)
                .find_map(|(index, _)| {
                    starts(&body[index..], &close)
                        .then_some(text.len() - body.len() + index + close.len())
                })
                .unwrap_or(text.len()),
        );
    }
    None
}

pub fn normalized<'a>(parts: impl IntoIterator<Item = &'a str>, limit: usize) -> Option<String> {
    let mut output = String::new();
    let mut len = 0;
    'parts: for mut part in parts {
        let mut space = !output.is_empty();
        while let Some(c) = part.chars().next() {
            if let Some(end) = hidden_end(part) {
                part = &part[end..];
                space = !output.is_empty();
                continue;
            }
            part = &part[c.len_utf8()..];
            if whitespace(c) {
                space = !output.is_empty();
                continue;
            }
            if space {
                output.push(' ');
                len += 1;
            }
            output.push(c);
            len += c.len_utf16();
            space = false;
            if len > limit {
                break 'parts;
            }
        }
    }
    let instructions = "# AGENTS.md instructions";
    if output.is_empty()
        || starts(&output, "<INSTRUCTIONS>")
        || (starts(&output, instructions)
            && !output
                .as_bytes()
                .get(instructions.len())
                .is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_'))
    {
        return None;
    }
    if len > limit {
        output.truncate(cut(&output, limit - 3).len());
        output.push_str("...");
    }
    Some(output)
}

pub fn parts(value: &Value) -> impl Iterator<Item = &Value> {
    value
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_else(|| std::slice::from_ref(value))
        .iter()
}

pub fn title_part(value: &Value) -> Option<&str> {
    value.as_str().or_else(|| {
        ["text", "content"].into_iter().find_map(|key| {
            value[key]
                .as_str()
                .filter(|text| cut(text, 1024).len() < text.len() || !trim(text).is_empty())
        })
    })
}

pub fn decoded_part(value: &Value) -> Option<&str> {
    let kind = value["type"].as_str().map(str::to_ascii_lowercase);
    let text = |key| value[key].as_str().is_some_and(|s| !s.is_empty());
    if text("tool_use_id") || (text("id") && text("name") && value.get("input").is_some()) {
        return None;
    }
    if !matches!(
        kind.as_deref(),
        None | Some("text" | "input_text" | "output_text")
    ) {
        return None;
    }
    value
        .as_str()
        .or_else(|| value["text"].as_str())
        .or_else(|| value["content"].as_str())
}

pub fn harness(text: &str) -> bool {
    let head = cut(
        text.trim_start_matches(|c: char| c.is_ascii_whitespace()),
        256,
    )
    .to_lowercase();
    let tag = head
        .strip_prefix('<')
        .and_then(|tail| tail.split(|c: char| whitespace(c) || c == '>').next());
    matches!(
        tag,
        Some(
            "agent-message"
                | "bash-input"
                | "bash-stderr"
                | "bash-stdout"
                | "command-args"
                | "command-message"
                | "command-name"
                | "cross-session-message"
                | "fork-boilerplate"
                | "local-command-caveat"
                | "local-command-stderr"
                | "local-command-stdout"
                | "mcp-polling-update"
                | "mcp-resource-update"
                | "system-reminder"
                | "task-notification"
                | "teammate-message"
                | "user-memory-input"
                | "user-prompt-submit-hook"
        )
    ) || [
        "<channel source=",
        "[request interrupted",
        "a message arrived from ",
        "another claude session sent a message",
        "no response requested.",
        "caveat: the messages below were generated by the user while running local commands",
        "this session is being continued from a previous conversation",
    ]
    .iter()
    .any(|prefix| head.starts_with(prefix))
}

pub fn between<'a>(text: &'a str, start: &str, end: &str) -> Option<&'a str> {
    Some(text.split_once(start)?.1.split_once(end)?.0)
}

pub fn harness_title(text: &str) -> Option<String> {
    let text = trim(text);
    if let Some(name) = starts(text, "<command-")
        .then(|| between(text, "<command-name>", "</command-name>"))
        .flatten()
        .map(trim)
        .filter(|name| !name.is_empty())
    {
        let args = between(text, "<command-args>", "</command-args>").unwrap_or_default();
        return normalized([name, args], 96);
    }
    for name in ["teammate-message", "agent-message"] {
        if let Some(tail) = text.strip_prefix(&format!("<{name}")) {
            let (_, body) = tail.split_once('>')?;
            let close = format!("</{name}>");
            return normalized([body.split_once(&close).map_or(body, |(body, _)| body)], 96);
        }
    }
    None
}

pub fn first_prompt(content: &Value) -> Option<String> {
    let body = parts(content)
        .filter_map(decoded_part)
        .collect::<Vec<_>>()
        .join("\n");
    let lower = body.to_ascii_lowercase();
    let text = match lower.find("<user_query>") {
        Some(start) => {
            let start = start + "<user_query>".len();
            let end = lower[start..]
                .find("</user_query>")
                .map_or(body.len(), |end| start + end);
            trim(&body[start..end])
        }
        None => trim(&body),
    };
    let head = cut(text, 64).to_ascii_lowercase();
    if text.is_empty()
        || harness(text)
        || head.starts_with("# agents.md instructions")
        || head.starts_with("<instructions>")
        || head.starts_with("<user_info>")
    {
        return None;
    }
    Some(cut(text, 256 * 1024).to_owned())
}

pub fn assistant_text(text: &str) -> Cow<'_, str> {
    if !text.contains("::orca-visual{") && !text.contains("::orca-webhook{") {
        return Cow::Borrowed(text);
    }
    let mut fence = None;
    let mut lines = Vec::new();
    for line in text.split('\n') {
        let bare = line.strip_suffix('\r').unwrap_or(line);
        let body = bare.trim_start_matches(' ');
        let fence_marker = body.chars().next().filter(|c| matches!(c, '\x60' | '~'));
        let mut fenced = fence.is_some();
        if bare.len() - body.len() <= 3 {
            if let Some(marker) = fence_marker {
                let length = body.bytes().take_while(|c| *c == marker as u8).count();
                let rest = &body[length..];
                match fence {
                    Some((open, min))
                        if open == marker
                            && length >= min
                            && rest.trim_matches([' ', '\t']).is_empty() =>
                    {
                        fence = None
                    }
                    None if length >= 3 && (marker == '~' || !rest.contains('\x60')) => {
                        fence = Some((marker, length));
                        fenced = true;
                    }
                    _ => {}
                }
            }
            if !fenced && is_directive(body) {
                continue;
            }
        }
        lines.push(line);
    }
    Cow::Owned(lines.join("\n"))
}

fn is_directive(line: &str) -> bool {
    if cut(line, 512).len() != line.len() || line.contains('\r') {
        return false;
    }
    let (visual, body) = if let Some(body) = line.strip_prefix("::orca-visual{") {
        (true, body)
    } else if let Some(body) = line.strip_prefix("::orca-webhook{") {
        (false, body)
    } else {
        return false;
    };
    let Some(mut rest) = body.trim_end_matches([' ', '\t']).strip_suffix('}') else {
        return false;
    };
    let mut attrs = HashMap::new();
    rest = rest.trim_start_matches([' ', '\t']);
    while !rest.is_empty() {
        let Some((key, after)) = rest.split_once("=\"") else {
            return false;
        };
        let Some((value, tail)) = after.split_once('"') else {
            return false;
        };
        if key.is_empty()
            || !key.bytes().all(|c| c.is_ascii_lowercase())
            || value.chars().any(|c| c < ' ' || c == '\u{7f}' || c == '\\')
            || attrs.insert(key, value).is_some()
        {
            return false;
        }
        rest = tail.trim_start_matches([' ', '\t']);
        if !rest.is_empty() && tail.len() == rest.len() {
            return false;
        }
    }
    if !visual {
        return attrs
            .get("hook")
            .and_then(|id| id.strip_prefix("wh_"))
            .is_some_and(|id| id.len() == 16 && id.bytes().all(|c| c.is_ascii_alphanumeric()));
    }
    let Some(file) = attrs.get("file") else {
        return false;
    };
    let base = file.split('.').next().unwrap_or_default().to_lowercase();
    let device = matches!(
        base.as_str(),
        "con" | "prn" | "aux" | "nul" | "conin$" | "conout$"
    ) || (base.starts_with("com") || base.starts_with("lpt"))
        && base.get(3..).is_some_and(|n| {
            matches!(
                n,
                "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        });
    !device
        && file.ends_with(".html")
        && !file.contains("..")
        && cut(file, 128).len() == file.len()
        && file.chars().next().is_some_and(char::is_alphanumeric)
        && file.chars().all(|c| {
            c.is_alphanumeric()
                || unicode_normalization::char::is_combining_mark(c)
                || matches!(c, '.' | '_' | '-')
        })
        && attrs
            .get("title")
            .is_none_or(|title| trim(title).encode_utf16().count() <= 120)
}

pub fn status_prompt(value: &str) -> Option<String> {
    const PREAMBLE: &str = "You are working inside Orca, a multi-agent IDE.";
    const LEAD: &str =
        "Please carry out this task from my Orca coordinator by following the brief I pasted below.";
    const TASK_ID: &str = "Your task ID is:";
    const TASK: &str = "=== TASK ===";
    const TAKEOVER: &str = "[Orca: your owner just handed you the workspace ";
    let trimmed = trim(value);
    if trimmed.starts_with("Orca: you were just created. Start your first-run setup.") {
        return Some("Getting set up".to_owned());
    }
    let take_over;
    let compact;
    let source = if let Some(workspace) = trimmed.strip_prefix(TAKEOVER) {
        if let Some((_, goal)) = workspace.split_once("Your owner's words:\n\n") {
            goal
        } else {
            let name = workspace
                .split_once(" (id:")
                .map_or(workspace, |(name, _)| name);
            take_over = format!("Took over {name}");
            &take_over
        }
    } else {
        let scan = cut(value, 24_576).trim_start_matches(whitespace);
        let scan = scan
            .strip_prefix(LEAD)
            .map_or(scan, |rest| rest.trim_start_matches(whitespace));
        let scan = if scan.starts_with("<pasted_content") {
            cut(scan, 64)
                .find('>')
                .map_or(scan, |end| scan[end + 1..].trim_start_matches(whitespace))
        } else {
            scan
        };
        if scan.starts_with(PREAMBLE) {
            let id = scan
                .split_once(TASK_ID)
                .map(|(_, rest)| {
                    rest.trim_start_matches(whitespace)
                        .split(whitespace)
                        .next()
                        .unwrap_or_default()
                })
                .unwrap_or_default();
            let task = scan
                .match_indices(TASK)
                .find(|(index, marker)| {
                    let end = index + marker.len();
                    (*index == 0 || matches!(scan.as_bytes()[index - 1], b'\n' | b'\r'))
                        && (end == scan.len() || matches!(scan.as_bytes()[end], b'\n' | b'\r'))
                })
                .map(|(index, _)| index)
                .or_else(|| {
                    (!scan.contains(['\r', '\n']))
                        .then(|| scan.find(TASK))
                        .flatten()
                });
            let mut result = PREAMBLE.to_owned();
            if !id.is_empty() {
                result.push_str(&format!(" {TASK_ID} {id}"));
            }
            if let Some(index) = task {
                if let Some(first) = scan[index + TASK.len()..]
                    .split('\n')
                    .map(trim)
                    .find(|line| !line.is_empty())
                    .filter(|line| !line.starts_with("</pasted_content"))
                {
                    let body = first
                        .split(whitespace)
                        .filter(|part| !part.is_empty())
                        .collect::<Vec<_>>()
                        .join(" ");
                    result.push_str(&format!(" {TASK} {body}"));
                }
            }
            compact = result;
            &compact
        } else {
            value
        }
    };
    let mut normalized = String::new();
    let mut separator = false;
    let mut len = 0;
    for ch in cut(source, 1664).trim_start_matches(whitespace).chars() {
        let line_break = matches!(ch, '\r' | '\n' | '\u{2028}' | '\u{2029}');
        if !line_break || !separator {
            normalized.push(if line_break { ' ' } else { ch });
            len += ch.len_utf16();
        }
        separator = line_break;
        if len >= 200 {
            break;
        }
    }
    let normalized = if len < 200 {
        normalized.trim_end_matches(whitespace)
    } else {
        cut(&normalized, 200)
    };
    (!normalized.is_empty()).then(|| normalized.to_owned())
}
