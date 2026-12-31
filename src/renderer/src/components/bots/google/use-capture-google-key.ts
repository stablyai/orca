import { useEffect, useEffectEvent, useState } from 'react'
import type { GoogleSetupFileResult } from '#shared/google/google-setup-ipc-types'
import type { GoogleSetupRunMode } from '#shared/google/google-setup-run'
import { isPlainRecord } from '#shared/validation/plain-record'
import { errorMessage } from '#shared/errors/error-message'
import {
  KEPT_PROMPT_VIEWS,
  useNativeChatViewState
} from '@/components/native-chat/pane/ownership/native-chat-view-memory'

/** Where the key file arrives from while the key step is open. Orca's own browser needs no watch:
 *  main takes the key as that page downloads it. */
export type KeySource = {
  kind: 'downloads'
  runId: string
  mode: GoogleSetupRunMode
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
const inFlightRuns = new Set<string>()
let watchingDownloads = false
let downloadsWatchToken = 0

function extractProjectId(text: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!isPlainRecord(parsed)) {
      return undefined
    }
    const block = isPlainRecord(parsed.installed)
      ? parsed.installed
      : isPlainRecord(parsed.web)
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
    if (!inFlightRuns.has(entry.runId) && !byRun.has(entry.runId)) {
      byRun.set(entry.runId, entry)
    }
  }
  return [...byRun.values()]
}

function startSharedDownloadsWatch(): void {
  if (watchingDownloads || uniqueRunEntries().length === 0) {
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
        if (uniqueRunEntries().length > 0) {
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
        inFlightRuns.add(chosen.runId)
        chosen.notify(result)
      }
      if (uniqueRunEntries().length > 0) {
        startSharedDownloadsWatch()
      }
    })
    .catch(() => {
      if (downloadsWatchToken === token) {
        watchingDownloads = false
      }
    })
}

function finishInFlightRun(runId: string): void {
  if (inFlightRuns.delete(runId) && uniqueRunEntries().length > 0) {
    startSharedDownloadsWatch()
  }
}

function subscribeDownloadsWatch(entry: DownloadsEntry): () => void {
  downloadsEntries.add(entry)
  if (!inFlightRuns.has(entry.runId)) {
    startSharedDownloadsWatch()
  }
  return () => {
    downloadsEntries.delete(entry)
    if (uniqueRunEntries().length === 0 && watchingDownloads) {
      downloadsWatchToken += 1
      watchingDownloads = false
      void window.api.googleSetup.stopWatchingDownloads().catch(() => {})
    }
  }
}

type KeyWatchError = { runId: string; message: string } | null

/** Kept with the chat tab: the key step's card shows it while the card that watches is off screen.
 *  By mode, so Take over leaves the last one's warning behind. */
export function useGoogleKeyWatchError(
  runId: string | undefined,
  mode: GoogleSetupRunMode | undefined
): [KeyWatchError, (error: KeyWatchError) => void] {
  return useNativeChatViewState<KeyWatchError>(
    runId && `google-key-watch-error:${runId}:${mode}`,
    null,
    KEPT_PROMPT_VIEWS
  )
}

/** Takes the app key the moment it lands in Downloads. */
export function useCaptureClientKey(
  source: KeySource,
  onClient: (text: string) => Promise<void>
): string | null {
  // Downloads can't be watched here: the same watch would fail at once, so only the file input is left. Holds the
  // failed watch's `requireProjectMatch`; null until one fails.
  const [unwatchable, setUnwatchable] = useState<boolean | null>(null)
  const runId = source?.runId
  const mode = source?.mode
  const projectId = source?.projectId
  const requireProjectMatch = source?.requireProjectMatch === true
  const [errorState, keepError] = useGoogleKeyWatchError(runId, mode)
  const setErrorState = useEffectEvent(keepError)
  const accept = useEffectEvent(async (armedRun: string, text: string) => {
    if (runId === armedRun) {
      await onClient(text)
    }
  })
  const gaveUp = !!runId && unwatchable === requireProjectMatch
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
          finishInFlightRun(runId)
          // A remote host may still take the key itself.
          setErrorState(requireProjectMatch ? null : { runId, message: result.message })
          setUnwatchable(requireProjectMatch)
          return
        }
        if (!result.ok) {
          finishInFlightRun(runId)
          setErrorState({ runId, message: result.message })
          return
        }
        setErrorState(null)
        void accept(runId, result.text)
          .catch((failure: unknown) => {
            if (live) {
              setErrorState({
                runId,
                message: errorMessage(failure)
              })
            }
          })
          .finally(() => finishInFlightRun(runId))
      }
    })
    return () => {
      live = false
      unsubscribe()
    }
  }, [runId, projectId, requireProjectMatch, gaveUp])
  return errorState && errorState.runId === runId ? errorState.message : null
}
