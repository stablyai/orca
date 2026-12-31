use super::*;
use std::sync::mpsc;

fn temp_dir(label: &str) -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("orca-file-watch-{label}-{nanos}"));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn waits_stay_flat_as_sibling_and_watched_file_writes_grow_tenfold() {
    use std::io::Write;
    let root = temp_dir("siblings");
    let dist = root.join("dist");
    std::fs::create_dir_all(&dist).unwrap();
    let file = dist.join("watched.txt");
    std::fs::write(&file, "v1").unwrap();
    let (tx, rx) = mpsc::channel();
    let watch = spawn_watch(file.clone(), move |r| {
        let _ = tx.send(r);
    })
    .unwrap();
    let counts = || {
        (
            watch.counts.waits.load(Ordering::Relaxed),
            watch.counts.settles.load(Ordering::Relaxed),
        )
    };

    thread::sleep(Duration::from_millis(300));
    assert_eq!(counts(), (0, 0), "idle");

    for n in [1_000, 10_000] {
        let (waits, settles) = counts();
        let started = Instant::now();
        for i in 0..n {
            std::fs::write(dist.join(format!("sibling-{n}-{i}.js")), "x").unwrap();
        }
        // Slow runners stretch the burst; under steady churn a window lasts MAX_SETTLE.
        let max_settles = 6 + (started.elapsed().as_millis() / MAX_SETTLE.as_millis()) as u64;
        // Outlast a full window so the next phase starts idle.
        thread::sleep(MAX_SETTLE + Duration::from_millis(400));
        assert!(rx.try_recv().is_err(), "sibling writes must not report");
        let (waits, settles) = (counts().0 - waits, counts().1 - settles);
        // Windows reads the folder; a burst costs a few doubling windows, not a wake per write.
        if cfg!(windows) {
            assert!(
                settles <= max_settles && waits <= 3 * settles + 2,
                "{n} siblings: {waits} waits, {settles} settles"
            );
        } else {
            assert_eq!((waits, settles), (0, 0), "{n} siblings");
        }
    }

    for n in [1_000, 10_000] {
        let (waits, settles) = counts();
        let mut appender = std::fs::OpenOptions::new()
            .append(true)
            .open(&file)
            .unwrap();
        for i in 0..n {
            appender.write_all(b"x").unwrap();
            // Spread the burst over the window so each batch could wake the thread.
            if i % 100 == 99 {
                thread::sleep(Duration::from_millis(1));
            }
        }
        drop(appender);
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)), Ok(Report::Update));
        loop {
            match rx.recv_timeout(Duration::from_secs(2)) {
                Ok(report) => assert_eq!(report, Report::Update),
                Err(err) => break assert_eq!(err, mpsc::RecvTimeoutError::Timeout),
            }
        }
        let (waits, settles) = (counts().0 - waits, counts().1 - settles);
        assert!(
            settles >= 1 && waits <= 4 * settles,
            "{n} writes: {waits} waits"
        );
    }
    assert!(watch.stop());
    let _ = std::fs::remove_dir_all(&root);
}

#[cfg(unix)]
#[test]
fn unreadable_file_keeps_its_watch() {
    use std::os::unix::fs::PermissionsExt;
    let root = temp_dir("unreadable");
    let file = root.join("watched.txt");
    std::fs::write(&file, "v1").unwrap();
    let (tx, rx) = mpsc::channel();
    let watch = spawn_watch(file.clone(), move |r| {
        let _ = tx.send(r);
    })
    .unwrap();
    for mode in [0o000, 0o644] {
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(mode)).unwrap();
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)), Ok(Report::Update));
    }
    std::fs::write(&file, "v2").unwrap();
    assert_eq!(rx.recv_timeout(Duration::from_secs(5)), Ok(Report::Update));
    assert!(watch.stop());
    let _ = std::fs::remove_dir_all(&root);
}
