use std::collections::{HashMap, VecDeque};
use std::sync::Arc;

/// Bounded FIFO observations of macOS paths; updating a path keeps its FIFO position.
/// Uses per-entry monotonic generations so remove+reinsert never lets a stale FIFO entry evict
/// the newer incarnation, and supports subtree invalidation on directory deletion.
pub(crate) struct MacosPathCache<T> {
    map: HashMap<Arc<str>, (u64, T)>,
    order: VecDeque<(Arc<str>, u64)>,
    next_gen: u64,
    cap: usize,
}

impl<T> MacosPathCache<T> {
    pub(crate) fn new(cap: usize) -> Self {
        Self {
            map: HashMap::new(),
            order: VecDeque::new(),
            next_gen: 1,
            cap: cap.max(1),
        }
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.map.len()
    }

    pub(crate) fn contains(&self, path: &str) -> bool {
        self.map.contains_key(path)
    }

    /// Returns the previous value; allocates only when `path` is new.
    pub(crate) fn insert(&mut self, path: &str, value: T) -> Option<T> {
        if let Some((_, existing)) = self.map.get_mut(path) {
            return Some(std::mem::replace(existing, value));
        }
        while self.map.len() >= self.cap {
            let Some((oldest, gen_id)) = self.order.pop_front() else {
                break;
            };
            if self.map.get(oldest.as_ref()).map(|(generation, _)| *generation) == Some(gen_id) {
                self.map.remove(oldest.as_ref());
            }
        }
        let gen_id = self.next_gen;
        self.next_gen = self.next_gen.wrapping_add(1);
        let key: Arc<str> = Arc::from(path);
        self.order.push_back((Arc::clone(&key), gen_id));
        self.map.insert(key, (gen_id, value));
        None
    }

    pub(crate) fn remove(&mut self, path: &str) {
        self.map.remove(path);
        self.compact_order();
    }

    pub(crate) fn remove_subtree(&mut self, path: &str) {
        self.map.remove(path);
        // Also invalidate descendants so a deleted/moved-out directory never turns later creates into updates.
        let prefix_slash = format!("{path}/");
        self.map.retain(|k, _| !k.starts_with(&prefix_slash));
        self.compact_order();
    }

    fn compact_order(&mut self) {
        if self.order.len() > self.cap.saturating_mul(2) {
            self.order.retain(|(p, g)| {
                self.map.get(p.as_ref()).map(|(generation, _)| *generation) == Some(*g)
            });
        }
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn clear(&mut self) {
        self.map.clear();
        self.map.shrink_to_fit();
        self.order.clear();
        self.order.shrink_to_fit();
    }
}
