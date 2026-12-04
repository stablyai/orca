import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import type { CodexHistoryNoticeReading } from '../../shared/diagnostics/perf-notice-signals'
import { codexHomeSessionsDir } from '../ai-vault/discovery/session-scanner-roots'
import { GUEST_CODEX_ACCOUNTS_ROOT_SEGMENTS } from '../codex-accounts/managed-homes/guest-codex-account-homes'
import {
  getOrcaUserDataPath,
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../codex/configuration/homes/codex-home-paths'
import type { CodexHistoryPreviewRequest } from '../codex/history/disk-usage/codex-history-disk-usage-worker-protocol'
import { resolveHostCodexSessionSourceHome } from '../codex/history/rollouts/codex-session-source-home'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import {
  listedPaths,
  workspaceParentPaths
} from '../workspaces/cleanup/chat-history/deleted-workspace-folders'
import { listedCatalogRevision } from '../workspaces/cleanup/chat-history/listed-catalog-revision'

const WORKER_BUDGET = { maxEntries: 64_000, timeMs: 8_000 }
const READ_DEADLINE_MS = 10_000

let active: {
  controller: AbortController
  windows: Set<number>
  result: Promise<CodexHistoryNoticeReading | null>
} | null = null

export function releaseCodexHistoryNoticeReading(windowId: number): void {
  if (active?.windows.delete(windowId) && active.windows.size === 0) {
    active.controller.abort()
  }
}

async function measure(
  store: RuntimeStore,
  signal: AbortSignal
): Promise<CodexHistoryNoticeReading | null> {
  const revision = listedCatalogRevision(store)
  const importHome = resolveHostCodexSessionSourceHome(store.getSettings())
  const cancelled = new Int32Array(new SharedArrayBuffer(4))
  const request: CodexHistoryPreviewRequest = {
    listed: [...new Set(listedPaths(store))],
    parents: workspaceParentPaths(store),
    accountRoots: [
      join(getOrcaUserDataPath(), 'codex-accounts'),
      join(homedir(), ...GUEST_CODEX_ACCOUNTS_ROOT_SEGMENTS)
    ],
    primaryHome: dirname(codexHomeSessionsDir()),
    systemHome: getSystemCodexHomePath(),
    managedHome: resolveOrcaManagedCodexHomePath(),
    importHome: importHome && isAbsolute(importHome) ? importHome : undefined,
    cancelled,
    budget: WORKER_BUDGET
  }
  const worker = spawnWorkerThread(
    resolveWorkerThreadEntryPath(
      currentWorkerEntryLayout(__dirname),
      'codex-history-disk-usage-worker-entry.js'
    ),
    { name: 'orca-codex-history-disk-usage', workerData: { codexHistoryPreview: request } }
  )
  const cancel = (): void => {
    Atomics.store(cancelled, 0, 1)
    void worker.terminate().catch(() => undefined)
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const reply = await new Promise<CodexHistoryNoticeReading | null>((resolve) => {
      let reading: CodexHistoryNoticeReading | null = null
      worker.once('message', (value: CodexHistoryNoticeReading) => {
        reading = value
      })
      worker.once('error', cancel)
      // Keep ownership until native I/O settles and the worker exits, including after a lost reply.
      worker.once('exit', (code) => resolve(code === 0 ? reading : null))
    })
    if (
      reply?.status === 'large' &&
      (revision === null || listedCatalogRevision(store) !== revision)
    ) {
      return { status: 'large', freeableBytes: 0 }
    }
    return reply
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

export function readCodexHistoryForNotice(
  store: RuntimeStore,
  windowId: number
): Promise<CodexHistoryNoticeReading | null> {
  // Windows' directory reads are not bounded by the stat walk's time budget.
  if (process.platform === 'win32' || store.getSettings().deleteAgentTranscriptsWithWorkspace) {
    return Promise.resolve(null)
  }
  if (!active) {
    const controller = new AbortController()
    const { signal } = controller
    const abandoned = new Promise<null>((resolve) => {
      signal.addEventListener('abort', () => resolve(null), { once: true })
    })
    const timer = setTimeout(() => controller.abort(), READ_DEADLINE_MS)
    timer.unref()
    const running = measure(store, signal).catch(() => null)
    active = {
      controller,
      windows: new Set(),
      result: Promise.race([running, abandoned]).finally(() => clearTimeout(timer))
    }
    void running.then(() => {
      active = null
    })
  }
  if (active.controller.signal.aborted) {
    return Promise.resolve(null)
  }
  active.windows.add(windowId)
  return active.result
}
