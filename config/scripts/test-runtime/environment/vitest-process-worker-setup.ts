import { vi } from 'vitest'

// The process worker's entry is build output, absent when tests run from src/; without this every file's
// first launch waits on a worker that can't load. Tests of worker routing build or mock their own host.
process.env.ORCA_CHILD_PROCESS_WORKER_DISABLED = '1'
// Same for the GitHub cache writer thread: its entry is build output, so tests commit in-process.
process.env.ORCA_GITHUB_CACHE_WRITER_INLINE = '1'
// The real-agent-home write guard covers this thread only, and Bun loads this worker from source, so
// its handler runs here: a test that would edit the developer's Codex config fails instead.
vi.mock(
  '../../../../src/main/codex/trust/project-trust/codex-project-trust-worker-spawn',
  async () => ({
    spawnCodexProjectTrustWorker: (
      await import('../../../../src/main/codex/trust/project-trust/codex-project-trust-worker.test-fixture')
    ).codexProjectTrustTestWorker.factory
  })
)
