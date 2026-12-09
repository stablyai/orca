#![cfg(any(target_os = "linux", target_os = "macos"))]

use std::fs;
use std::io::Write;
use std::os::unix::fs::{symlink, MetadataExt};
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

#[test]
fn moving_an_admitted_folder_outside_does_not_transfer_restore_authority() {
    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let fixture = std::env::temp_dir().canonicalize().unwrap().join(format!(
        "orca-folder-rewind-{}-{unique}",
        std::process::id()
    ));
    fs::create_dir(&fixture).unwrap();
    let root = fixture.join("workspace");
    let moved = fixture.join("moved");
    let backup = fixture.join("backup");
    fs::create_dir(&root).unwrap();
    fs::create_dir(&backup).unwrap();
    fs::write(root.join("note"), b"before").unwrap();
    let metadata = fs::metadata(&root).unwrap();
    let command = |action| {
        let mut command = Command::new(env!("CARGO_BIN_EXE_orca-sidecar"));
        command
            .current_dir(&root)
            .args(["folder-checkpoint", action])
            .arg(&root)
            .args([metadata.dev().to_string(), metadata.ino().to_string()]);
        command
    };
    let baseline = command("capture").output().unwrap();
    assert!(baseline.status.success());
    fs::rename(&root, &moved).unwrap();
    symlink(&moved, &root).unwrap();
    fs::write(moved.join("note"), b"outside").unwrap();

    let mut child = command("restore")
        .arg(&backup)
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let _ = child.stdin.take().unwrap().write_all(&baseline.stdout);
    assert!(!child.wait().unwrap().success());
    assert_eq!(fs::read(moved.join("note")).unwrap(), b"outside");
    assert_eq!(fs::read_dir(backup).unwrap().count(), 0);
    fs::remove_dir_all(fixture).unwrap();
}
