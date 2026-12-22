// Watches the host Downloads folder for an out-of-process browser engine (orcad sidecar/Chromium)
// with one shared ref-counted watcher while any setup run awaits a key on an engine tab.
import { mkdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { googleSetupAwaitsKey, type GoogleSetupRun } from '../../shared/google/google-setup-run'
import { parseGoogleClientFile } from './google-client-file'
import {
  findGoogleKeyInFolder,
  googleKeyFileStamp,
  observeFolderForGoogleKeyFiles,
  type GoogleSetupKeyFileResult
} from './google-key-download-watch'
import type { GoogleSetupKeyDownloadDeps } from './google-setup-key-download'

const ENGINE_UNWATCHABLE_REASON =
  "Orca can't watch this server's Downloads folder for the downloaded key. Use Import a key file instead."

const isOnClientStep = (run: GoogleSetupRun): boolean =>
  run.steps.client?.status === 'active' || run.steps.client?.status === 'needs-user'

const fileIdentity = async (filePath: string): Promise<string | null> => {
  const info = await stat(filePath).catch(() => null)
  return info?.isFile() ? googleKeyFileStamp(info) : null
}

export function watchGoogleSetupEngineDownloads(
  deps: Omit<GoogleSetupKeyDownloadDeps, 'saved'>,
  host: { downloadsDir: () => string; workspaceOfPage: (browserPageId: string) => string | null },
  runsEvents: {
    onChange: (listener: (run: GoogleSetupRun) => void) => () => void
    onForget: (listener: (botId: string) => void) => () => void
    syncOnInstall?: boolean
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
    if (!run.browserPageId || !googleSetupAwaitsKey(run)) {
      return false
    }
    const pageWorkspace = host.workspaceOfPage(run.browserPageId)
    return Boolean(pageWorkspace && deps.botWorkspace(run.botId) === pageWorkspace)
  }
  const currentLiveRuns = (): GoogleSetupRun[] => {
    const byBot = new Map(deps.runs().map((r) => [r.botId, r]))
    const live: GoogleSetupRun[] = []
    for (const [botId, snapshot] of armed) {
      const current = byBot.get(botId)
      if (current && current.id === snapshot.id && ownsEngineTab(current)) {
        armed.set(botId, current)
        live.push(current)
      } else {
        armed.delete(botId)
      }
    }
    return live
  }
  const isTargetLive = (t: GoogleSetupRun): boolean => {
    const live = currentLiveRuns()
    return (
      live.some(
        (r) => r.id === t.id && r.browserPageId === t.browserPageId && r.projectId === t.projectId
      ) && live.filter((r) => r.projectId === t.projectId).length === 1
    )
  }
  const reportRefusal = (run: GoogleSetupRun, reason: string): Promise<void> =>
    deps.keyRefused(run, reason).then(
      () => undefined,
      (error: unknown) => console.warn('[google-setup] could not report the key download', error)
    )
  const reportSoleClient = (runs: readonly GoogleSetupRun[], reason: string): Promise<void> => {
    const clientRuns = runs.filter(isOnClientStep)
    return clientRuns.length === 1 ? reportRefusal(clientRuns[0], reason) : Promise.resolve()
  }
  const reportUnwatchableOnce = (run: GoogleSetupRun): Promise<void> => {
    if (!isOnClientStep(run) || unwatchableReported.has(run.id)) {
      return Promise.resolve()
    }
    unwatchableReported.add(run.id)
    return reportRefusal(run, ENGINE_UNWATCHABLE_REASON)
  }
  const stopWatch = (stop?: AbortController): void => {
    ;(stop ?? activeWatch?.stop)?.abort()
    if (!stop || activeWatch?.stop === stop) {
      activeWatch = null
      handledFiles.clear()
      if (armed.size === 0) {
        unwatchableDir = null
      }
    }
  }
  const rememberHandled = (key: string): void => {
    handledFiles.add(key)
    if (handledFiles.size > 128) {
      handledFiles.delete(handledFiles.values().next().value!)
    }
  }
  const pickTarget = async (
    liveRuns: readonly GoogleSetupRun[],
    projectId: string | undefined
  ): Promise<GoogleSetupRun | null> => {
    if (!projectId) {
      await reportSoleClient(liveRuns, "the downloaded key doesn't name a Google Cloud project.")
      return null
    }
    const exact = liveRuns.filter((run) => run.projectId === projectId)
    if (exact.length === 1) {
      return exact[0]
    }
    if (exact.length > 1) {
      const msg = `more than one setup is waiting on project ${projectId}.`
      await Promise.all(exact.filter(isOnClientStep).map((r) => reportRefusal(r, msg)))
      return null
    }
    const clientRuns = liveRuns.filter(isOnClientStep)
    if (clientRuns.length === 1) {
      const [only] = clientRuns
      await reportRefusal(
        only,
        only.projectId
          ? `the key is for project ${projectId}, not ${only.projectId}.`
          : "this setup hasn't recorded a Google Cloud project ID yet."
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
    const liveRuns = currentLiveRuns()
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
      await reportSoleClient(liveRuns, result.message)
      return false
    }
    const beforeId = await fileIdentity(result.filePath)
    // Reject stale deliveries if the path changed after readFile; re-read fresh runs after await.
    if (!beforeId || beforeId !== result.fileStamp) {
      return false
    }
    const freshRuns = currentLiveRuns()
    if (freshRuns.length === 0) {
      stopWatch(stop)
      return true
    }
    const attemptKey = `${beforeId}\0${freshRuns
      .map((r) => `${r.id}:${r.projectId ?? ''}`)
      .sort()
      .join('\0')}`
    if (handledFiles.has(beforeId) || handledFiles.has(attemptKey)) {
      return false
    }
    rememberHandled(attemptKey)
    const parsed = parseGoogleClientFile(result.text)
    if (!parsed.ok) {
      await reportSoleClient(freshRuns, parsed.message)
      return false
    }
    const target = await pickTarget(freshRuns, parsed.projectId)
    if (!target) {
      return false
    }
    const live = (): boolean => !disposed && !stop.signal.aborted && isTargetLive(target)
    try {
      if (await deps.importKey(result.text, live, target)) {
        rememberHandled(beforeId)
        if ((await fileIdentity(result.filePath)) === beforeId) {
          await rm(result.filePath, { force: true }).catch((e: unknown) =>
            console.error('[google-setup] could not delete the imported key download', e)
          )
        }
        if (live()) {
          await deps
            .keyArrived(target)
            .catch((e: unknown) =>
              console.warn('[google-setup] could not report the key download', e)
            )
        }
        const cur = armed.get(target.botId)
        if (cur?.id === target.id && cur.projectId === target.projectId) {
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
  const enqueue = (stop: AbortController, dir: string, result: GoogleSetupKeyFileResult) => {
    const next = queue.then(() => processFile(stop, dir, result))
    queue = next.then(
      () => {},
      () => {}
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
        const filePath = join(dir, found.name)
        const info = await stat(filePath).catch(() => null)
        if (!info?.isFile() || info.mtimeMs !== found.modifiedAt) {
          return
        }
        const fileStamp = googleKeyFileStamp(info)
        if (await enqueue(stop, dir, { ok: true, text: found.text, filePath, fileStamp })) {
          stopWatch(stop)
        }
      }
    )
  }
  const ensureWatching = (newlyArmed?: GoogleSetupRun): void => {
    if (disposed || armed.size === 0) {
      return stopWatch()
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
    stopWatch()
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
  const dropBot = (botId: string): void => {
    if (armed.delete(botId) && armed.size === 0) {
      stopWatch()
    }
  }
  const syncRun = (run: GoogleSetupRun): void => {
    if (!ownsEngineTab(run)) {
      return dropBot(run.botId)
    }
    const prev = armed.get(run.botId)
    armed.set(run.botId, run)
    if (unwatchableDir === host.downloadsDir()) {
      void reportUnwatchableOnce(run)
      return
    }
    ensureWatching(
      !prev || prev.id !== run.id || prev.projectId !== run.projectId ? run : undefined
    )
  }
  const unsubChange = runsEvents.onChange(syncRun)
  const unsubForget = runsEvents.onForget(dropBot)
  if (runsEvents.syncOnInstall !== false) {
    deps.runs().forEach(syncRun)
  }
  return () => {
    disposed = true
    unsubChange()
    unsubForget()
    armed.clear()
    unwatchableReported.clear()
    stopWatch()
  }
}
