import { yieldToEventLoop } from '../../../../shared/concurrency/event-loop-yield'

/** Runs for at most `budgetMs`; true once its work is finished. */
export type SyntaxHighlightJob = (budgetMs: number) => boolean

// Tokenizing runs on the renderer thread, so every block together gets one slice shorter than a frame.
const SLICE_BUDGET_MS = 6
// Stay below MAX_ACTIVE_LIVE_TOKENIZERS (16) so active jobs never evict and restart each other.
const MAX_CONCURRENT_JOBS = 8

const activeJobs = new Set<SyntaxHighlightJob>()
const queuedJobs = new Set<SyntaxHighlightJob>()
let running = false

function promoteQueuedJobs(): void {
  while (activeJobs.size < MAX_CONCURRENT_JOBS && queuedJobs.size > 0) {
    const next = queuedJobs.values().next().value
    if (!next) {
      break
    }
    queuedJobs.delete(next)
    activeJobs.add(next)
  }
}

async function runJobs(): Promise<void> {
  running = true
  try {
    while (activeJobs.size > 0 || queuedJobs.size > 0) {
      promoteQueuedJobs()
      await yieldToEventLoop()
      promoteQueuedJobs()
      const deadline = performance.now() + SLICE_BUDGET_MS
      // A snapshot of the active window, so a job sent to the back waits for the next slice.
      for (const job of Array.from(activeJobs)) {
        const remaining = deadline - performance.now()
        if (remaining <= 0) {
          break
        }
        if (!activeJobs.has(job)) {
          continue
        }
        let finished = true
        try {
          finished = job(remaining)
        } catch {
          // The lines colored so far stay; the rest keeps its plain text.
        }
        activeJobs.delete(job)
        if (!finished) {
          // Move unfinished work to the back of the active window so long blocks cannot starve siblings.
          activeJobs.add(job)
        }
      }
      promoteQueuedJobs()
    }
  } finally {
    running = false
  }
}

/** Shares one time slice per task across every block still highlighting; returns a cancel. */
export function scheduleSyntaxHighlighting(job: SyntaxHighlightJob): () => void {
  if (!activeJobs.has(job) && !queuedJobs.has(job)) {
    if (activeJobs.size < MAX_CONCURRENT_JOBS) {
      activeJobs.add(job)
    } else {
      queuedJobs.add(job)
    }
  }
  if (!running) {
    void runJobs()
  }
  return () => {
    activeJobs.delete(job)
    queuedJobs.delete(job)
    promoteQueuedJobs()
  }
}
