use std::collections::HashSet;
use std::path::Path;
use std::time::{Duration, Instant};

const WINDOW: Duration = Duration::from_millis(50);
/// Long enough to join the create/write/close or temp/rename events of one save.
const EARLY_WINDOW: Duration = Duration::from_millis(5);
const QUIET_BEFORE_EARLY: Duration = Duration::from_millis(500);
const MAX_EARLY_PATHS: usize = 8;
/// Time a message needs to reach the host before its batch closes.
const HOST_SLACK: Duration = Duration::from_millis(5);

/// Schedules batches: every change waits the full window, unless the host batches again and the change is small and follows a quiet spell.
#[derive(Default)]
pub(crate) struct FlushWindow {
    host_batch: Option<Duration>,
    burst: Option<EarlyBurst>,
    early: bool,
    deadline: Option<Instant>,
    full_deadline: Option<Instant>,
    last_flush: Option<Instant>,
}

/// Later events of a burst that started early join the host's open batch, so the head start splits no host message.
struct EarlyBurst {
    host_closes: Option<Instant>,
    /// Older clients group until 150 ms (two host batches) pass without a message.
    trailing_end: Instant,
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

    /// Whether the open window belongs to the first, early message of a burst.
    pub fn is_early(&self) -> bool {
        self.early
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
            Some(batch) => self.batched_deadline(now, batch, full),
        });
    }

    fn batched_deadline(&mut self, now: Instant, batch: Duration, full: Instant) -> Instant {
        self.early = self
            .last_flush
            .is_none_or(|last| now.saturating_duration_since(last) >= QUIET_BEFORE_EARLY);
        if self.early {
            self.burst = Some(EarlyBurst {
                host_closes: None,
                trailing_end: now + batch * 2,
            });
            return now + EARLY_WINDOW;
        }
        let Some(burst) = &self.burst else {
            return full;
        };
        let joins = [
            burst
                .host_closes
                .and_then(|end| end.checked_sub(HOST_SLACK)),
            Some(burst.trailing_end),
        ];
        joins
            .into_iter()
            .flatten()
            .filter(|end| *end > now)
            .fold(full, Instant::min)
    }

    pub fn widen_if_busy(&mut self, pending_paths: usize) {
        if pending_paths > MAX_EARLY_PATHS {
            self.widen();
        }
    }

    /// Gives an early window its full length.
    pub fn widen(&mut self) {
        if self.early {
            self.early = false;
            self.deadline = self.full_deadline;
            self.burst = None;
        }
    }

    pub fn flushed(&mut self, now: Instant) {
        self.clear();
        self.last_flush = Some(now);
        if let (Some(burst), Some(batch)) = (&mut self.burst, self.host_batch) {
            if burst.host_closes.is_none_or(|end| now >= end) {
                burst.host_closes = Some(now + batch);
            }
        }
    }

    pub fn clear(&mut self) {
        self.early = false;
        self.deadline = None;
        self.full_deadline = None;
    }
}

/// Git holds this lock while it rewrites a worktree, and an early message would make hosts look twice.
/// Covers the watched root and repositories nested in it, but not one that encloses it.
pub(crate) fn git_is_writing_files<'a>(
    root: &Path,
    changed: impl Iterator<Item = &'a str>,
) -> bool {
    let mut folders = HashSet::from([root]);
    for path in changed {
        let nested = Path::new(path).ancestors().skip(1);
        folders.extend(nested.take_while(|dir| *dir != root && dir.starts_with(root)));
    }
    folders.into_iter().any(holds_git_lock)
}

fn holds_git_lock(worktree: &Path) -> bool {
    let dot_git = worktree.join(".git");
    let Ok(kind) = dot_git.symlink_metadata() else {
        return false;
    };
    // A linked worktree's Git folder can sit in a privacy-protected place, so macOS assumes a write.
    if cfg!(target_os = "macos") && !kind.is_dir() {
        return true;
    }
    if dot_git.join("index.lock").exists() {
        return true;
    }
    // Reading a FIFO would block the watcher.
    kind.is_file()
        && std::fs::read_to_string(&dot_git).is_ok_and(|link| {
            link.strip_prefix("gitdir:")
                .is_some_and(|dir| worktree.join(dir.trim()).join("index.lock").exists())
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

    /// Host messages and native flushes for changes at these times, with the host's 75 ms and 100 ms rule.
    fn simulate(host_batch_ms: Option<u16>, changes: &[u32]) -> (Vec<u32>, Vec<u32>) {
        let start = Instant::now();
        let mut window = FlushWindow::new(host_batch_ms);
        let (mut native, mut host): (Vec<u32>, Vec<u32>) = (Vec::new(), Vec::new());
        for ms in 0..=changes.last().unwrap() + 60 {
            let now = start + ms * MS;
            if window.deadline().is_some_and(|deadline| now >= deadline) {
                window.flushed(now);
                native.push(ms);
                let last = host.last().copied().unwrap_or(0);
                if host.is_empty() || ms > last {
                    let cadence = if host.is_empty() {
                        0
                    } else {
                        (last + 100).saturating_sub(ms)
                    };
                    host.push(ms + cadence.clamp(75, 100));
                }
            }
            if changes.contains(&ms) {
                window.arm(now);
            }
        }
        (native, host)
    }

    #[test]
    fn an_early_start_adds_at_most_one_host_message() {
        assert_eq!(simulate(None, &[0, 90, 170]).1, [125, 225]);
        assert_eq!(
            simulate(Some(75), &[0, 90, 170]),
            (vec![5, 140, 210], vec![80, 215])
        );
        assert_eq!(simulate(Some(75), &[0, 120]).0, [5, 150]);
        let mut seed = 0x9E37_79B9_u32;
        for _ in 0..5_000 {
            let mut changes = vec![0];
            for _ in 0..12 {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                changes.push(changes.last().unwrap() + 1 + seed % 160);
            }
            let (before, now) = (simulate(None, &changes).1, simulate(Some(75), &changes).1);
            assert!(
                now.len() <= before.len() + 1,
                "{changes:?}: {before:?} then {now:?}"
            );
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
                git_is_writing_files(&primary, std::iter::empty()),
                git_is_writing_files(&linked, std::iter::empty()),
            )
        };
        let linked_unknown = cfg!(target_os = "macos");
        assert_eq!(locked(), (false, linked_unknown));
        std::fs::write(linked_git_dir.join("index.lock"), "").unwrap();
        assert_eq!(locked(), (false, true));
        std::fs::remove_file(linked_git_dir.join("index.lock")).unwrap();
        std::fs::write(primary.join(".git/index.lock"), "").unwrap();
        assert_eq!(locked(), (true, linked_unknown));

        let nested_file = base.join("primary/docs/page.md");
        let nested =
            |file: &Path| git_is_writing_files(&base, [file.to_str().unwrap()].into_iter());
        assert!(nested(&nested_file));
        assert!(!nested(&base.join("other/page.md")));
        std::fs::remove_dir_all(&base).unwrap();
    }
}
