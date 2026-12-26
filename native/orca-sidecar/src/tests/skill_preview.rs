use super::*;
use std::fs;
#[cfg(unix)]
use std::os::unix::fs::symlink;

#[cfg(unix)]
#[test]
fn replaced_parents_cannot_redirect_reads_or_enumeration() -> io::Result<()> {
    let base = std::env::temp_dir()
        .canonicalize()?
        .join(format!("orca-preview-{}", std::process::id()));
    fs::create_dir(&base)?;
    let root = base.join("skill");
    let scripts = root.join("scripts");
    let outside = base.join("outside");
    fs::create_dir_all(&scripts)?;
    fs::create_dir(&outside)?;
    fs::write(scripts.join("safe.py"), "raise Exception()")?;
    fs::write(outside.join("secret"), "private")?;
    let pinned = pin_root(root.to_str().unwrap())?;
    let parent = child(&pinned, "scripts")?;
    fs::rename(&scripts, base.join("saved"))?;
    symlink(&outside, &scripts)?;
    assert!(read_text(&pinned, "scripts/secret").is_err());
    assert!(child(&pinned, "scripts").is_err());
    assert_eq!(read_text(&parent, "safe.py")?, "raise Exception()");
    let mut result = Preview {
        files: vec!["SKILL.md".into()],
        content: None,
        limited: false,
    };
    let mut left = MAX_ENTRIES;
    result.list(&parent, "scripts/", 2, &mut left)?;
    assert_eq!(result.files, ["SKILL.md", "scripts/safe.py"]);
    fs::rename(&root, base.join("original"))?;
    symlink(&outside, &root)?;
    assert!(pin_root(root.to_str().unwrap()).is_err());
    assert!(read_text(&pinned, "secret").is_err());
    result.list(&pinned, "", 1, &mut left)?;
    assert_eq!(result.files, ["SKILL.md", "scripts/safe.py"]);
    fs::remove_dir_all(base)
}

#[test]
fn only_regular_bounded_text_is_read() -> io::Result<()> {
    let base = std::env::temp_dir()
        .canonicalize()?
        .join(format!("orca-text-{}", std::process::id()));
    fs::create_dir(&base)?;
    let dir = pin_root(base.to_str().unwrap())?;
    fs::write(base.join("SKILL.md"), "# Demo")?;
    assert_eq!(read_text(&dir, "SKILL.md")?, "# Demo");
    fs::write(base.join("binary"), [0, 1])?;
    fs::write(base.join("large"), vec![b'a'; MAX_BYTES as usize + 1])?;
    #[cfg(unix)]
    symlink("SKILL.md", base.join("link"))?;
    fs::write(base.join("source"), "test")?;
    fs::hard_link(base.join("source"), base.join("hard"))?;
    for path in [
        "../secret",
        "/example/notes.txt",
        "..\\secret",
        "link",
        "hard",
        "binary",
        "large",
        "SKILL.md:stream",
    ] {
        assert!(read_text(&dir, path).is_err(), "{path}");
    }
    fs::remove_dir_all(base)
}
