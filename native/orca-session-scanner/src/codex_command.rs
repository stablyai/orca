use regex::Regex;
use std::sync::LazyLock;

fn quote_word(word: &str) -> String {
    if word.is_empty() {
        return "''".to_owned();
    }
    let mut output = String::new();
    let mut remaining = word;
    while !remaining.is_empty() {
        let mut allowed = if remaining.starts_with('^') { 2 } else { 7 };
        let mut end = usize::from(allowed == 2);
        for ch in remaining[end..].chars() {
            let mut next = allowed;
            if !(ch.is_ascii_alphanumeric() || "+./:@]_-".contains(ch)) {
                next &= !1;
            }
            if "'^\\".contains(ch) {
                next &= !2;
            }
            if "`$!^".contains(ch) {
                next &= !4;
            }
            if next == 0 {
                break;
            }
            allowed = next;
            end += ch.len_utf8();
        }
        let (chunk, rest) = remaining.split_at(end);
        remaining = rest;
        if allowed & 1 != 0 {
            output.push_str(chunk);
        } else if allowed & 2 != 0 {
            output.push('\'');
            output.push_str(chunk);
            output.push('\'');
        } else {
            output.push('"');
            for ch in chunk.chars() {
                if matches!(ch, '"' | '\\') {
                    output.push('\\');
                }
                output.push(ch);
            }
            output.push('"');
        }
    }
    output
}

pub fn presentation<'a>(words: impl Iterator<Item = &'a str>) -> String {
    static REDACTIONS: LazyLock<[(Regex, &str); 4]> = LazyLock::new(|| {
        [
            (
                Regex::new(r"(?i)\bbearer[ \t]+[a-z0-9._~+/-]{16,}=*").expect("bearer"),
                "Bearer [REDACTED_SECRET]",
            ),
            (
                Regex::new(r"sk-[A-Za-z0-9]{20,}").expect("API key"),
                "[REDACTED_SECRET]",
            ),
            (
                Regex::new(r"\bAKIA[0-9A-Z]{16}\b").expect("AWS key"),
                "[REDACTED_SECRET]",
            ),
            (
                Regex::new(
                    r#"(?i)\b(api[_-]?key|token|secret|password)\b(\s*[:=]\s*)(["']?)[^\s"']{8,}"#,
                )
                .expect("assignment"),
                "${1}${2}${3}[REDACTED_SECRET]",
            ),
        ]
    });
    let mut command = String::new();
    for (i, word) in words.enumerate() {
        if word.contains('\0') {
            return "<command included NUL byte>".to_owned();
        }
        if i > 0 {
            command.push(' ');
        }
        command.push_str(&quote_word(word));
    }
    for (regex, replacement) in REDACTIONS.iter() {
        if let std::borrow::Cow::Owned(redacted) = regex.replace_all(&command, *replacement) {
            command = redacted;
        }
    }
    command
}
