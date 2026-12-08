//! The Node item and message body rules, from the shapes `journal-storage-native-shape.test.ts` writes.
use serde_json::Value;
use std::sync::LazyLock;

static SHAPES: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("stored-message-body.shape"))
        .expect("bundled message body shapes parse")
});

/// ECMAScript `String.prototype.trim` whitespace.
pub fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

fn is_tag(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|tag| !tag.trim_matches(is_js_space).is_empty())
}

/// True for a key or union tag this build does not declare (`storageVerdict` is `newer`).
pub fn declares_more(body: &Value) -> bool {
    undeclared(body, &SHAPES["storage"])
}

/// `declares_more` for an item body of any kind.
pub fn item_declares_more(body: &Value) -> bool {
    undeclared(body, &SHAPES["item"])
}

/// `isAdmissibleAgentJournalMessageBody`.
pub fn is_admissible(body: &Value) -> bool {
    admits(body, &SHAPES["admit"])
}

fn undeclared(value: &Value, shape: &Value) -> bool {
    if let Some(inner) = shape.get("z") {
        return undeclared(value, inner);
    }
    if let Some(element) = shape.get("a") {
        let items = value.as_array();
        return items.is_some_and(|items| items.iter().any(|item| undeclared(item, element)));
    }
    if let Some(tag) = shape["u"].as_str() {
        let found = &value[tag];
        return match found.as_str().and_then(|name| shape["arms"].get(name)) {
            Some(arm) => undeclared(value, arm),
            None => is_tag(found),
        };
    }
    let (Some(fields), Some(object)) = (shape["o"].as_object(), value.as_object()) else {
        return false;
    };
    object
        .iter()
        .any(|(key, value)| fields.get(key).is_none_or(|field| undeclared(value, field)))
}

fn admits(value: &Value, shape: &Value) -> bool {
    if let Some(leaf) = shape.as_str() {
        return match leaf {
            "s" => value.is_string(),
            "S" => value.as_str().is_some_and(|text| !text.is_empty()),
            "w" => is_tag(value),
            "n" => value.is_number(),
            "N" => value.as_f64().is_some_and(|number| number >= 0.0),
            "i" => value.as_f64().is_some_and(|number| number.fract() == 0.0),
            "b" => value.is_boolean(),
            _ => true,
        };
    }
    if let Some(inner) = shape.get("z") {
        return value.is_null() || admits(value, inner);
    }
    if let Some(literals) = shape["l"].as_array() {
        return literals.contains(value);
    }
    if let Some(element) = shape.get("a") {
        let items = value.as_array();
        return items.is_some_and(|items| items.iter().all(|item| admits(item, element)));
    }
    if let Some(tag) = shape["u"].as_str() {
        let found = &value[tag];
        return match found.as_str().and_then(|name| shape["arms"].get(name)) {
            Some(arm) => admits(value, arm),
            None => shape["open"] == true && is_tag(found),
        };
    }
    let (Some(fields), Some(object)) = (shape["o"].as_object(), value.as_object()) else {
        return false;
    };
    let required = shape["r"].as_array();
    fields.iter().all(|(key, field)| match object.get(key) {
        Some(value) => admits(value, field),
        None => required.is_none_or(|keys| !keys.iter().any(|name| name == key)),
    })
}
