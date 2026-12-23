use std::path::Path;
use std::time::{Duration, Instant};

const WINDOW: Duration = Duration::from_millis(50);
/// Long enough to join the create/write/close or temp/rename events of one save.
const EARLY_WINDOW: Duration = Duration::from_millis(5);
const QUIET_BEFORE_EARLY: Duration = Duration::from_millis(500);
const MAX_EARLY_PATHS: usize = 8;
/// Host batches that a burst's later events still meet, so an early start splits no host message.
const JOINED_HOST_BATCHES: u32 = 2;

/// Schedules batches: every change waits the full window, unless the host batches again and the change is small and follows a quiet spell.
#[derive(Default)]
pub(crate) struct FlushWindow {
    host_batch: Option<Duration>,
    burst_start: Option<Instant>,
    deadline: Option<Instant>,
    full_deadline: Option<Instant>,
    last_flush: Option<Instant>,
}

impl FlushWindow {
    pub fn new(host_batch_ms: Option<u16>) -> Self {
        Self {
            host_batch: host_batch_ms
                .filter(|ms| *ms > 0)
                .map(|ms| Duration::from_millis(ms.into())),
            ..Self::default()
        }
    }

    pub fn deadline(&self) -> Option<Instant> {
        self.deadline
    }

    pub fn is_early(&self) -> bool {
        self.deadline < self.full_deadline
    }

    /// Starts a window unless one is open; an open window never moves past its full deadline.
    pub fn arm(&mut self, now: Instant) {
        if self.deadline.is_some() {
            return;
        }
        let full = now + WINDOW;
        self.full_deadline = Some(full);
        self.deadline = Some(match self.host_batch {
            None => full,
            Some(batch) => self.batched_deadline(now, batch).min(full),
        });
    }

    fn batched_deadline(&mut self, now: Instant, batch: Duration) -> Instant {
        let quiet = self
            .last_flush
            .is_none_or(|last| now.saturating_duration_since(last) >= QUIET_BEFORE_EARLY);
        if quiet {
            self.burst_start = Some(now);
            return now + EARLY_WINDOW;
        }
        self.burst_start
            .and_then(|start| {
                (1..=JOINED_HOST_BATCHES)
                    .map(|n| start + batch * n)
                    .find(|end| *end > now)
            })
            .unwrap_or(now + WINDOW)
    }

    pub fn widen_if_busy(&mut self, pending_paths: usize) {
        if pending_paths > MAX_EARLY_PATHS {
            self.widen();
        }
    }

    pub fn widen(&mut self) {
        if self.deadline.is_some() {
            self.deadline = self.full_deadline;
            self.burst_start = None;
        }
    }

    pub fn flushed(&mut self, now: Instant) {
        self.clear();
        self.last_flush = Some(now);
    }

    pub fn clear(&mut self) {
        self.deadline = None;
        self.full_deadline = None;
    }
}

/// Git holds this lock while it rewrites a worktree, and an early message would make hosts look twice.
pub(crate) fn git_is_writing_files(root: &Path) -> bool {
    let dot_git = root.join(".git");
    // A linked worktree's Git folder can sit in a privacy-protected place, so macOS assumes a write.
    if cfg!(target_os = "macos") && dot_git.symlink_metadata().is_ok_and(|git| !git.is_dir()) {
        return true;
    }
    if dot_git.join("index.lock").exists() {
        return true;
    }
    std::fs::read_to_string(&dot_git).is_ok_and(|link| {
        link.strip_prefix("gitdir:")
            .is_some_and(|dir| root.join(dir.trim()).join("index.lock").exists())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: Duration = Duration::from_millis(1);

    #[test]
    fn hosts_that_do_not_batch_always_get_the_full_window() {
        let start = Instant::now();
        let mut window = FlushWindow::new(None);
        window.arm(start);
        assert_eq!(window.deadline(), Some(start + 50 * MS));
        window.flushed(start + 50 * MS);
        window.arm(start + 60 * MS);
        assert_eq!(window.deadline(), Some(start + 110 * MS));
    }

    #[test]
    fn only_small_changes_after_quiet_flush_early() {
        let start = Instant::now();
        let mut window = FlushWindow::new(Some(75));
        window.arm(start);
        assert_eq!(window.deadline(), Some(start + 5 * MS));
        window.widen_if_busy(8);
        window.arm(start + 3 * MS);
        assert_eq!(window.deadline(), Some(start + 5 * MS));
        window.widen_if_busy(9);
        assert_eq!(window.deadline(), Some(start + 50 * MS));

        window.flushed(start + 50 * MS);
        assert_eq!(window.deadline(), None);
        let busy = start + 549 * MS;
        window.arm(busy);
        assert_eq!(window.deadline(), Some(busy + 50 * MS));
        window.flushed(busy + 50 * MS);
        let quiet = busy + 550 * MS;
        window.arm(quiet);
        assert_eq!(window.deadline(), Some(quiet + 5 * MS));
    }

    #[test]
    fn later_events_of_an_early_burst_reach_the_host_batch_it_opened() {
        let start = Instant::now();
        for (event_ms, flush_ms) in [
            (20, 70),
            (40, 75),
            (74, 75),
            (90, 140),
            (120, 150),
            (160, 210),
        ] {
            let mut window = FlushWindow::new(Some(75));
            window.arm(start);
            window.flushed(start + 5 * MS);
            window.arm(start + event_ms * MS);
            assert_eq!(window.deadline(), Some(start + flush_ms * MS), "{event_ms}");
        }
    }

    #[test]
    fn finds_the_git_lock_of_primary_and_linked_worktrees() {
        let base = std::env::temp_dir().join(format!("orca-git-lock-{}", std::process::id()));
        let (primary, linked) = (base.join("primary"), base.join("linked"));
        let linked_git_dir = primary.join(".git/worktrees/linked");
        std::fs::create_dir_all(&linked_git_dir).unwrap();
        std::fs::create_dir_all(&linked).unwrap();
        std::fs::write(
            linked.join(".git"),
            "gitdir: ../primary/.git/worktrees/linked\n",
        )
        .unwrap();
        let locked = || {
            (
                git_is_writing_files(&primary),
                git_is_writing_files(&linked),
            )
        };
        let linked_unknown = cfg!(target_os = "macos");
        assert_eq!(locked(), (false, linked_unknown));
        std::fs::write(linked_git_dir.join("index.lock"), "").unwrap();
        assert_eq!(locked(), (false, true));
        std::fs::remove_file(linked_git_dir.join("index.lock")).unwrap();
        std::fs::write(primary.join(".git/index.lock"), "").unwrap();
        assert_eq!(locked(), (true, linked_unknown));
        std::fs::remove_dir_all(&base).unwrap();
    }
}
