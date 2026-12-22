import { useEffect, useEffectEvent, useState } from 'react'
import type { GoogleSetupFileResult } from '../../../../../shared/google/google-setup-ipc-types'

/** Where the key file arrives from while the key step is open. Orca's own browser needs no watch:
 *  main takes the key as that page downloads it. */
export type KeySource = {
  kind: 'downloads'
  runId: string
  projectId?: string
  /** When true (remote non-guide-browser setup), ignore keys for other projects instead of shipping them. */
  requireProjectMatch?: boolean
} | null

type DownloadsEntry = {
  runId: string
  projectId?: string
  requireProjectMatch?: boolean
  notify: (result: GoogleSetupFileResult) => void
}

// Share one Downloads watch IPC per renderer so split panes never abort each other in a loop,
// and deliver each file to at most one owner per runId (routed by projectId across multiple bots).
const downloadsEntries = new Set<DownloadsEntry>()
let watchingDownloads = false
let downloadsWatchToken = 0

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function extractProjectId(text: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!isRecord(parsed)) {
      return undefined
    }
    const block = isRecord(parsed.installed)
      ? parsed.installed
      : isRecord(parsed.web)
        ? parsed.web
        : null
    const id = block?.project_id
    return typeof id === 'string' && id.length > 0 ? id : undefined
  } catch {
    return undefined
  }
}

function uniqueRunEntries(): DownloadsEntry[] {
  const byRun = new Map<string, DownloadsEntry>()
  for (const entry of downloadsEntries) {
    if (!byRun.has(entry.runId)) {
      byRun.set(entry.runId, entry)
    }
  }
  return [...byRun.values()]
}

function startSharedDownloadsWatch(): void {
  if (watchingDownloads || downloadsEntries.size === 0) {
    return
  }
  watchingDownloads = true
  const token = ++downloadsWatchToken
  void window.api.googleSetup
    .watchDownloads()
    .then((result) => {
      if (downloadsWatchToken !== token) {
        return
      }
      watchingDownloads = false
      if (!result.ok && result.stopped) {
        if (downloadsEntries.size > 0) {
          startSharedDownloadsWatch()
        }
        return
      }
      if (!result.ok && result.unwatchable) {
        const snapshot = [...downloadsEntries]
        downloadsEntries.clear()
        for (const entry of snapshot) {
          entry.notify(result)
        }
        return
      }
      const runs = uniqueRunEntries()
      let chosen: DownloadsEntry | null = null
      if (result.ok) {
        const fileProject = extractProjectId(result.text)
        const exact = fileProject ? runs.filter((e) => e.projectId === fileProject) : []
        if (exact.length === 1) {
          chosen = exact[0]
        } else if (exact.length === 0 && runs.length === 1 && !runs[0].requireProjectMatch) {
          chosen = runs[0]
        }
      } else if (runs.length === 1 && !runs[0].requireProjectMatch) {
        chosen = runs[0]
      }
      if (chosen) {
        for (const entry of downloadsEntries) {
          if (entry.runId === chosen.runId) {
            downloadsEntries.delete(entry)
          }
        }
        chosen.notify(result)
      }
      if (downloadsEntries.size > 0) {
        startSharedDownloadsWatch()
      }
    })
    .catch(() => {
      if (downloadsWatchToken === token) {
        watchingDownloads = false
      }
    })
}

function subscribeDownloadsWatch(entry: DownloadsEntry): () => void {
  downloadsEntries.add(entry)
  startSharedDownloadsWatch()
  return () => {
    downloadsEntries.delete(entry)
    if (downloadsEntries.size === 0 && watchingDownloads) {
      downloadsWatchToken += 1
      watchingDownloads = false
      void window.api.googleSetup.stopWatchingDownloads().catch(() => {})
    }
  }
}

/** Takes the app key the moment it lands in Downloads. */
export function useCaptureClientKey(
  source: KeySource,
  onClient: (text: string) => Promise<void>
): { error: string | null; gaveUp: boolean } {
  const [errorState, setErrorState] = useState<{ runId: string; message: string } | null>(null)
  // Downloads can't be watched here: waiting again would fail at once, so only the file input is left.
  const [downloadsUnwatchable, setDownloadsUnwatchable] = useState(false)
  const [round, setRound] = useState(0)
  const runId = source?.runId
  const projectId = source?.projectId
  const requireProjectMatch = source?.requireProjectMatch
  const accept = useEffectEvent(async (armedRun: string, text: string) => {
    if (runId === armedRun) {
      await onClient(text)
    }
  })
  const gaveUp = downloadsUnwatchable && !!runId
  useEffect(() => {
    if (!runId || gaveUp) {
      return undefined
    }
    let live = true
    const unsubscribe = subscribeDownloadsWatch({
      runId,
      projectId,
      requireProjectMatch,
      notify: (result) => {
        if (!live) {
          return
        }
        if (!result.ok && result.unwatchable) {
          setErrorState({ runId, message: result.message })
          setDownloadsUnwatchable(true)
          return
        }
        if (!result.ok) {
          setErrorState({ runId, message: result.message })
          setRound((value) => value + 1)
          return
        }
        setErrorState(null)
        void accept(runId, result.text).catch((failure: unknown) => {
          if (live) {
            setErrorState({
              runId,
              message: failure instanceof Error ? failure.message : String(failure)
            })
            // Wait for the next download, e.g. after creating the right kind of key.
            setRound((value) => value + 1)
          }
        })
      }
    })
    return () => {
      live = false
      unsubscribe()
    }
  }, [runId, projectId, requireProjectMatch, round, gaveUp])
  return { error: errorState && errorState.runId === runId ? errorState.message : null, gaveUp }
}
