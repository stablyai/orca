use rusqlite::{params, Connection, OptionalExtension};

const MIN_TERM_LENGTH: usize = 4;
const MIN_SIMILARITY: f64 = 0.82;

fn similarity(left: &str, right: &str) -> f64 {
    let a: Vec<_> = left.encode_utf16().collect();
    let b: Vec<_> = right.encode_utf16().collect();
    let mut previous = vec![0; b.len() + 1];
    let mut current = previous.clone();
    for unit in &a {
        for (j, other) in b.iter().enumerate() {
            current[j + 1] = if unit == other {
                previous[j] + 1
            } else {
                previous[j + 1].max(current[j])
            };
        }
        std::mem::swap(&mut previous, &mut current);
    }
    2.0 * f64::from(previous[b.len()]) / (a.len() + b.len()) as f64
}

pub fn correction(
    db: &Connection,
    term: &str,
    scope: &str,
    since: Option<&str>,
    mut accepts: impl FnMut(Option<&str>, Option<&str>, &str, &str) -> bool,
    seeks: &mut usize,
) -> rusqlite::Result<Option<String>> {
    let lowered = term.to_lowercase();
    let length = lowered.encode_utf16().count();
    if !(MIN_TERM_LENGTH..=40).contains(&length) {
        return Ok(None);
    }
    let mut counts = db.prepare_cached("SELECT s.cwd_key,s.cwd,s.file_path,s.agent FROM messages_fts JOIN messages m ON m.id=messages_fts.rowid JOIN sessions s ON s.id=m.session_row_id WHERE messages_fts MATCH ?1 AND m.role!='tool' AND (?2 IS NULL OR s.updated_at >= ?2) ORDER BY messages_fts.rowid DESC")?;
    let mut count = |needle: &str, limit| -> rusqlite::Result<usize> {
        let quote = format!("\"{}\"", needle.replace('"', "\"\""));
        let expression = if scope == "conversation" {
            format!("{{user_text assistant_text}}: ({quote})")
        } else {
            quote
        };
        let mut rows = counts.query(params![expression, since])?;
        let mut matched = 0;
        let mut examined = 0;
        while let Some(row) = rows.next()? {
            examined += 1;
            if accepts(
                row.get::<_, Option<String>>(0)?.as_deref(),
                row.get::<_, Option<String>>(1)?.as_deref(),
                &row.get::<_, String>(2)?,
                &row.get::<_, String>(3)?,
            ) {
                matched += 1;
            }
            if matched >= limit || examined >= 10_000 {
                break;
            }
        }
        Ok(matched)
    };
    if count(term, 1)? > 0 {
        return Ok(None);
    }
    let mut first = lowered.chars();
    let a = first.next().expect("length checked");
    let b = first.next().expect("length checked");
    let mut lookup = db.prepare_cached(
        "SELECT term FROM temp.session_search_vocab WHERE term >= ? ORDER BY term LIMIT 1",
    )?;
    for prefix in [format!("{a}{b}"), format!("{b}{a}"), a.to_string()] {
        let mut next = prefix.clone();
        let mut candidates = Vec::new();
        while *seeks < 4000 {
            *seeks += 1;
            let found: Option<String> = lookup.query_row([&next], |row| row.get(0)).optional()?;
            let Some(found) = found.filter(|term| term.starts_with(&prefix)) else {
                break;
            };
            next = format!("{found}\0");
            if !(length.saturating_sub(2).max(3)..=length + 2).contains(&found.chars().count()) {
                continue;
            }
            let score = similarity(&lowered, &found);
            if score >= MIN_SIMILARITY {
                candidates.push((found, score));
            }
        }
        candidates.sort_by(|(left, a), (right, b)| b.total_cmp(a).then_with(|| left.cmp(right)));
        let mut best = None;
        let mut best_rank = (0.0, 0);
        for (candidate, score) in candidates.into_iter().take(8) {
            let visible = count(&candidate, 64)?;
            if visible >= 2 && (score, visible) > best_rank {
                best = Some(candidate);
                best_rank = (score, visible);
            }
        }
        if best.is_some() {
            return Ok(best);
        }
    }
    Ok(None)
}
