use std::time::{Duration, Instant};

const WINDOW: Duration = Duration::from_millis(50);
/// Long enough to join the create/write/close or temp/rename events of one save.
const EARLY_WINDOW: Duration = Duration::from_millis(5);
const QUIET_BEFORE_EARLY: Duration = Duration::from_millis(500);
const MAX_EARLY_PATHS: usize = 8;

/// Schedules batches: a small change after a quiet spell goes out early, anything busier waits the full window.
#[derive(Default)]
pub(crate) struct FlushWindow {
    deadline: Option<Instant>,
    full_deadline: Option<Instant>,
    last_flush: Option<Instant>,
}

impl FlushWindow {
    pub fn deadline(&self) -> Option<Instant> {
        self.deadline
    }

    /// Starts a window unless one is open; an open window never moves past its full deadline.
    pub fn arm(&mut self, now: Instant) {
        if self.deadline.is_some() {
            return;
        }
        let quiet = self
            .last_flush
            .is_none_or(|last| now.saturating_duration_since(last) >= QUIET_BEFORE_EARLY);
        self.deadline = Some(now + if quiet { EARLY_WINDOW } else { WINDOW });
        self.full_deadline = Some(now + WINDOW);
    }

    pub fn widen_if_busy(&mut self, pending_paths: usize) {
        if pending_paths > MAX_EARLY_PATHS {
            self.widen();
        }
    }

    pub fn widen(&mut self) {
        if self.deadline.is_some() {
            self.deadline = self.full_deadline;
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

#[cfg(test)]
mod tests {
    use super::*;

    const MS: Duration = Duration::from_millis(1);

    #[test]
    fn only_small_changes_after_quiet_flush_early() {
        let start = Instant::now();
        let mut window = FlushWindow::default();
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
}
