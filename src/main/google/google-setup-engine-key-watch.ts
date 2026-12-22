// Watches the host Downloads folder for an out-of-process browser engine (orcad sidecar/Chromium)
// with one shared ref-counted watcher while any setup run awaits a key on an engine tab.
import { mkdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { googleSetupAwaitsKey, type GoogleSetupRun } from '../../shared/google/google-setup-run'
import { parseGoogleClientFile } from './google-client-file'
import {
  findGoogleKeyInFolder,
  observeFolderForGoogleKeyFiles,
  type GoogleSetupKeyFileResult
} from './google-key-download-watch'
import type { GoogleSetupKeyDownloadDeps } from './google-setup-key-download'

const ENGINE_UNWATCHABLE_REASON =
  "Orca can't watch this server's Downloads folder for the downloaded key. Use Import a key file instead."

function isOnClientStep(run: GoogleSetupRun): boolean {
  const status = run.steps.client?.status
  return status === 'active' || status === 'needs-user'
}

async function fileIdentity(filePath: string): Promise<string | null> {
  const info = await stat(filePath).catch(() => null)
  return info?.isFile() ? `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}` : null
}

export function watchGoogleSetupEngineDownloads(
  deps: GoogleSetupKeyDownloadDeps,
  host: { downloadsDir: () => string; workspaceOfPage: (browserPageId: string) => string | null },
  runsEvents: {
    onChange: (listener: (run: GoogleSetupRun) => void) => () => void
    onForget: (listener: (botId: string) => void) => () => void
  }
): () => void {
  const armed = new Map<string, GoogleSetupRun>()
  const unwatchableReported = new Set<string>()
  const handledFiles = new Set<string>()
  let unwatchableDir: string | null = null
  let activeWatch: { dir: string; stop: AbortController } | null = null
  let queue: Promise<void> = Promise.resolve()
  let disposed = false

  const ownsEngineTab = (run: GoogleSetupRun): boolean => {
    const page = run.browserPageId
    const workspace = deps.botWorkspace(run.botId)
    return Boolean(
      page && workspace && googleSetupAwaitsKey(run) && host.workspaceOfPage(page) === workspace
    )
  }
  const isRunLive = (target: GoogleSetupRun): boolean =>
    deps
      .runs()
      .some(
        (r) => r.id === target.id && r.browserPageId === target.browserPageId && ownsEngineTab(r)
      )
  const reportRefusal = (run: GoogleSetupRun, reason: string): Promise<void> =>
    deps.keyRefused(run, reason).then(
      () => undefined,
      (error: unknown) => console.warn('[google-setup] could not report the key download', error)
    )
  const reportUnwatchableOnce = (run: GoogleSetupRun): Promise<void> => {
    if (!isOnClientStep(run) || unwatchableReported.has(run.id)) {
      return Promise.resolve()
    }
    unwatchableReported.add(run.id)
    return reportRefusal(run, ENGINE_UNWATCHABLE_REASON)
  }
  const stopWatch = (stop: AbortController): void => {
    stop.abort()
    if (activeWatch?.stop === stop) {
      activeWatch = null
      handledFiles.clear()
      if (armed.size === 0) {
        unwatchableDir = null
      }
    }
  }
  const stopActiveWatch = (): void => {
    if (activeWatch) {
      stopWatch(activeWatch.stop)
    } else if (armed.size === 0) {
      handledFiles.clear()
      unwatchableDir = null
    }
  }
  const pickTarget = async (
    liveRuns: readonly GoogleSetupRun[],
    projectId: string | undefined
  ): Promise<GoogleSetupRun | null> => {
    const clientRuns = liveRuns.filter(isOnClientStep)
    // Require exact projectId provenance before importing from shared host Downloads.
    if (!projectId) {
      if (clientRuns.length === 1) {
        await reportRefusal(
          clientRuns[0],
          "the downloaded key doesn't name a Google Cloud project, so Orca didn't import it automatically."
        )
      }
      return null
    }
    const exact = liveRuns.filter((run) => run.projectId === projectId)
    if (exact.length === 1) {
      return exact[0]
    }
    if (exact.length > 1) {
      await Promise.all(
        exact
          .filter(isOnClientStep)
          .map((run) =>
            reportRefusal(
              run,
              `more than one setup is waiting on project ${projectId}, so Orca didn't pick one automatically.`
            )
          )
      )
      return null
    }
    if (clientRuns.length === 1) {
      const [only] = clientRuns
      await reportRefusal(
        only,
        only.projectId
          ? `the key is for project ${projectId}, not ${only.projectId}.`
          : "this setup hasn't recorded a Google Cloud project ID yet, so Orca couldn't match the downloaded key."
      )
    }
    return null
  }
  const processFile = async (
    stop: AbortController,
    dir: string,
    result: GoogleSetupKeyFileResult
  ): Promise<boolean> => {
    if (disposed || stop.signal.aborted) {
      return true
    }
    const liveRuns = [...armed.entries()].flatMap(([botId, run]) =>
      isRunLive(run) ? [run] : (armed.delete(botId), [])
    )
    if (liveRuns.length === 0) {
      stopWatch(stop)
      return true
    }
    if (!result.ok) {
      if (result.unwatchable) {
        unwatchableDir = dir
        stopWatch(stop)
        await Promise.all(liveRuns.map(reportUnwatchableOnce))
        return true
      }
      const clientRuns = liveRuns.filter(isOnClientStep)
      if (clientRuns.length === 1) {
        await reportRefusal(clientRuns[0], result.message)
      }
      return false
    }
    const beforeId = await fileIdentity(result.filePath)
    const attemptKey = beforeId
      ? `${beforeId}\0${liveRuns
          .map((r) => `${r.id}:${r.projectId ?? ''}`)
          .sort()
          .join('\0')}`
      : null
    if (!beforeId || !attemptKey || handledFiles.has(beforeId) || handledFiles.has(attemptKey)) {
      return false
    }
    const rememberHandled = (key: string): void => {
      handledFiles.add(key)
      if (handledFiles.size > 128) {
        handledFiles.delete(handledFiles.values().next().value!)
      }
    }
    rememberHandled(attemptKey)
    const parsed = parseGoogleClientFile(result.text)
    if (!parsed.ok) {
      const clientRuns = liveRuns.filter(isOnClientStep)
      if (clientRuns.length === 1) {
        await reportRefusal(clientRuns[0], parsed.message)
      }
      return false
    }
    const target = await pickTarget(liveRuns, parsed.projectId)
    if (!target) {
      return false
    }
    const live = (): boolean => !disposed && !stop.signal.aborted && isRunLive(target)
    try {
      if (await deps.importKey(result.text, live)) {
        rememberHandled(beforeId)
        if ((await fileIdentity(result.filePath)) === beforeId) {
          await rm(result.filePath, { force: true }).catch((error: unknown) =>
            console.error('[google-setup] could not delete the imported key download', error)
          )
        }
        if (live()) {
          await deps
            .keyArrived(target)
            .catch((error: unknown) =>
              console.warn('[google-setup] could not report the key download', error)
            )
        }
        if (armed.get(target.botId)?.id === target.id) {
          armed.delete(target.botId)
        }
      }
    } catch (error) {
      await reportRefusal(target, error instanceof Error ? error.message : String(error))
    }
    if (armed.size === 0) {
      stopWatch(stop)
      return true
    }
    return false
  }
  const enqueue = (
    stop: AbortController,
    dir: string,
    result: GoogleSetupKeyFileResult
  ): Promise<boolean> => {
    const next = queue.then(() => processFile(stop, dir, result))
    queue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }
  const scanExistingForRun = (stop: AbortController, dir: string, run: GoogleSetupRun): void => {
    if (!run.projectId) {
      return
    }
    void findGoogleKeyInFolder(dir, { since: run.startedAt, projectId: run.projectId }).then(
      async (found) => {
        if (!found || disposed || stop.signal.aborted || activeWatch?.stop !== stop) {
          return
        }
        const item = { ok: true as const, text: found.text, filePath: join(dir, found.name) }
        if (await enqueue(stop, dir, item)) {
          stopWatch(stop)
        }
      }
    )
  }
  const ensureWatching = (newlyArmed?: GoogleSetupRun): void => {
    if (disposed || armed.size === 0) {
      stopActiveWatch()
      return
    }
    const dir = host.downloadsDir()
    if (unwatchableDir === dir) {
      if (newlyArmed) {
        void reportUnwatchableOnce(newlyArmed)
      }
      return
    }
    if (activeWatch?.dir === dir) {
      if (newlyArmed) {
        scanExistingForRun(activeWatch.stop, dir, newlyArmed)
      }
      return
    }
    stopActiveWatch()
    const stop = new AbortController()
    activeWatch = { dir, stop }
    // Ensure ~/Downloads exists on fresh headless VPSes before starting fs.watch.
    void mkdir(dir, { recursive: true })
      .catch(() => {})
      .then(() => {
        if (disposed || stop.signal.aborted || activeWatch?.stop !== stop || armed.size === 0) {
          return
        }
        observeFolderForGoogleKeyFiles(dir, stop.signal, (result) => enqueue(stop, dir, result))
        for (const run of armed.values()) {
          scanExistingForRun(stop, dir, run)
        }
      })
  }
  const syncRun = (run: GoogleSetupRun): void => {
    if (!ownsEngineTab(run)) {
      if (armed.delete(run.botId) && armed.size === 0) {
        stopActiveWatch()
      }
      return
    }
    const prev = armed.get(run.botId)
    armed.set(run.botId, run)
    const changed = !prev || prev.id !== run.id || prev.projectId !== run.projectId
    if (unwatchableDir === host.downloadsDir()) {
      void reportUnwatchableOnce(run)
      return
    }
    ensureWatching(changed ? run : undefined)
  }
  deps.runs().forEach(syncRun)
  const unsubChange = runsEvents.onChange(syncRun)
  const unsubForget = runsEvents.onForget((botId) => {
    if (armed.delete(botId) && armed.size === 0) {
      stopActiveWatch()
    }
  })
  return () => {
    disposed = true
    unsubChange()
    unsubForget()
    armed.clear()
    unwatchableReported.clear()
    stopActiveWatch()
  }
}
