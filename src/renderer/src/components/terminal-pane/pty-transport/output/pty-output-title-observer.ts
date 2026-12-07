import {
  type AgentStatus,
  isCursorNativeAgentTitle,
  shouldSuppressCursorNativeTitle
} from '../../../../../../shared/agent-status/title/agent-title-core'
import {
  detectAgentStatusFromTitle,
  normalizeTerminalTitle
} from '../../../../../../shared/agent-status/title/agent-title-status'
import { createAgentStatusTracker } from '../../../../../../shared/agent-status/title/agent-title-status-tracker'
import { clearWorkingIndicators } from '../../../../../../shared/agent-status/title/agent-title-working-indicators'
import { STALE_WORKING_TITLE_TIMEOUT_MS } from '../../../../../../shared/terminal/output/terminal-output-side-effects'
import type { IpcPtyTransportOptions } from '../pty-transport-types'
import type { PendingPtySideEffect } from './pty-output-side-effect-queue'

type PtyOutputTitleObserverOptions = Pick<
  IpcPtyTransportOptions,
  'onTitleChange' | 'onAgentBecameIdle' | 'onAgentBecameWorking' | 'onAgentExited'
> & {
  initialAgentTitle?: string
}

export type PtyOutputTitleObserver = {
  getLastEmittedTitle: () => string | null
  countWorkingTitles: (titles: string[]) => number
  processObservedTitles: (
    titles: string[],
    titleScanEffect: PendingPtySideEffect['titleScanEffect'],
    suppressAgentTracker: boolean,
    namedCodexStatus?: PendingPtySideEffect['namedCodexStatus']
  ) => void
  applyProgramActivity: (activity: AgentStatus | null) => void
  seedProgramActivity: (activity: AgentStatus | null) => void
  clearStaleTitleTimer: () => void
  reset: () => void
}

export function createPtyOutputTitleObserver({
  onTitleChange,
  onAgentBecameIdle,
  onAgentBecameWorking,
  onAgentExited,
  initialAgentTitle
}: PtyOutputTitleObserverOptions): PtyOutputTitleObserver {
  let lastEmittedTitle: string | null =
    initialAgentTitle !== undefined ? normalizeTerminalTitle(initialAgentTitle) : null
  let namedCodexTitle: { raw: string; status: 'idle' | 'working' } | null = null
  let staleTitleTimer: ReturnType<typeof setTimeout> | null = null
  const initialTrackerTitle =
    initialAgentTitle !== undefined && !isCursorNativeAgentTitle(initialAgentTitle)
      ? initialAgentTitle
      : undefined
  const agentTracker =
    onAgentBecameIdle || onAgentBecameWorking || onAgentExited
      ? createAgentStatusTracker(
          onAgentBecameIdle,
          onAgentBecameWorking,
          onAgentExited,
          initialTrackerTitle
        )
      : null

  function isWorkingTitle(title: string | null): boolean {
    return title !== null && detectAgentStatusFromTitle(title) === 'working'
  }

  function countWorkingTitles(titles: string[]): number {
    let count = 0
    for (const title of titles) {
      if (isWorkingTitle(normalizeTerminalTitle(title))) {
        count += 1
      }
    }
    return count
  }

  function applyObservedTerminalTitle(
    title: string,
    suppressAgentTracker: boolean,
    namedCodexStatus?: PendingPtySideEffect['namedCodexStatus']
  ): void {
    if (namedCodexStatus && !suppressAgentTracker) {
      namedCodexTitle = { raw: title, status: namedCodexStatus }
    } else if (namedCodexTitle?.raw !== title) {
      namedCodexTitle = null
    }
    lastEmittedTitle = normalizeTerminalTitle(title)
    onTitleChange?.(lastEmittedTitle, title)
    if (!suppressAgentTracker) {
      agentTracker?.handleTitle(
        title,
        namedCodexTitle ? { hookStatus: namedCodexTitle.status } : undefined
      )
    }
  }

  function clearStaleTitleTimer(): void {
    if (staleTitleTimer !== null) {
      clearTimeout(staleTitleTimer)
      staleTitleTimer = null
    }
  }

  function processObservedTitles(
    titles: string[],
    titleScanEffect: PendingPtySideEffect['titleScanEffect'],
    suppressAgentTracker: boolean,
    namedCodexStatus?: PendingPtySideEffect['namedCodexStatus']
  ): void {
    if (!onTitleChange) {
      return
    }
    if (titles.length > 0) {
      clearStaleTitleTimer()
      for (const title of titles) {
        if (isCursorNativeAgentTitle(title)) {
          if (!shouldSuppressCursorNativeTitle(lastEmittedTitle)) {
            applyObservedTerminalTitle(title, true)
          }
          continue
        }
        applyObservedTerminalTitle(title, suppressAgentTracker, namedCodexStatus)
      }
    } else if (titleScanEffect === 'ignored-cursor-native') {
      clearStaleTitleTimer()
    } else if (
      titleScanEffect === 'stale-probe' &&
      !suppressAgentTracker &&
      isWorkingTitle(lastEmittedTitle)
    ) {
      clearStaleTitleTimer()
      staleTitleTimer = setTimeout(() => {
        staleTitleTimer = null
        if (isWorkingTitle(lastEmittedTitle)) {
          const cleared = clearWorkingIndicators(lastEmittedTitle ?? '')
          lastEmittedTitle = cleared
          // Same provenance as main's timer: a paused agent is not a completed task.
          onTitleChange(cleared, cleared, { staleWorkingTitleClear: true })
          agentTracker?.handleTitle(cleared, { staleWorkingTitleClear: true })
        }
      }, STALE_WORKING_TITLE_TIMEOUT_MS)
    }
  }

  return {
    getLastEmittedTitle: () => lastEmittedTitle,
    countWorkingTitles,
    processObservedTitles,
    applyProgramActivity: (activity) => {
      namedCodexTitle = null
      agentTracker?.handleProgramActivity(activity)
    },
    seedProgramActivity: (activity) => {
      namedCodexTitle = null
      agentTracker?.seedProgramActivity(activity)
    },
    clearStaleTitleTimer,
    reset: () => {
      namedCodexTitle = null
      clearStaleTitleTimer()
      agentTracker?.reset()
    }
  }
}
