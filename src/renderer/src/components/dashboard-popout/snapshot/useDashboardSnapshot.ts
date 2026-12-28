import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  EMPTY_DASHBOARD_SNAPSHOT,
  type DashboardCard,
  type DashboardSnapshot
} from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { patchDashboardSnapshotFromAgentStatus } from './dashboard-agent-status-patch'
import {
  dashboardCardKey,
  dashboardCardChangesSince
} from '../../dashboard/snapshot/dashboard-card-changes'
import { KeyedDeadlines } from '../../../../../shared/collections/keyed-deadlines'

const TOPOLOGY_REFRESH_DEBOUNCE_MS = 250
const TOPOLOGY_REFRESH_MAX_WAIT_MS = 1_000

/** A decayed dot has nothing left to refresh for, even though its row's decay instant has passed. */
export function cardDeadline({ statusDecaysAt, dotState }: DashboardCard): number | undefined {
  return dotState === 'working' || dotState === 'blocked' || dotState === 'waiting'
    ? statusDecaysAt
    : undefined
}

function* cardDeadlines(cards: DashboardCard[]): Iterable<[string, number]> {
  for (const [index, card] of cards.entries()) {
    const at = cardDeadline(card)
    if (at !== undefined) {
      yield [String(index), at]
    }
  }
}

/** Animate column membership changes only, not content updates. */
function columnSignature(snapshot: DashboardSnapshot): string {
  return snapshot.cards
    .map((card) => `${dashboardCardKey(card)}:${card.dispatchOnly ? 'unknown' : card.bucket}`)
    .sort()
    .join(',')
}

function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
}

/** Hidden-document transitions reject ready with InvalidStateError, including pop-out occlusion by the main window. */
function documentIsHidden(): boolean {
  return document.visibilityState === 'hidden'
}

/** Transition snapshots paint above all z-index layers; skip morphing while a terminal dialog is open. */
export function terminalDialogIsOpen(): boolean {
  return document.querySelector('[role="dialog"][data-state="open"]') !== null
}

/** Receive relayed snapshots and request one on mount; animate column membership changes when the document permits it. */
export function useDashboardSnapshot(): DashboardSnapshot {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot>(EMPTY_DASHBOARD_SNAPSHOT)
  const columnSignatureRef = useRef('')
  const retainedRepoIconsRef = useRef<DashboardSnapshot['repoIconsByRepoId']>(undefined)
  const snapshotRef = useRef(snapshot)

  useEffect(() => {
    let topologyRefreshTimer: ReturnType<typeof setTimeout> | null = null
    let topologyRefreshStartedAt: number | null = null
    let staleRefreshTimer: ReturnType<typeof setTimeout> | null = null
    let deadlines = new KeyedDeadlines()
    const transientClearWatermarks = new Map<string, number>()

    const requestTopologyRefresh = (): void => {
      if (topologyRefreshTimer) {
        clearTimeout(topologyRefreshTimer)
      }
      const now = Date.now()
      if (topologyRefreshStartedAt == null) {
        topologyRefreshStartedAt = now
      }
      const remainingMaxWait = Math.max(
        0,
        TOPOLOGY_REFRESH_MAX_WAIT_MS - (now - topologyRefreshStartedAt)
      )
      topologyRefreshTimer = setTimeout(
        () => {
          topologyRefreshTimer = null
          topologyRefreshStartedAt = null
          void window.api.dashboard.requestSnapshot()
        },
        Math.min(TOPOLOGY_REFRESH_DEBOUNCE_MS, remainingMaxWait)
      )
    }

    const scheduleStaleRefresh = (next: DashboardSnapshot, changes: number[] | null): void => {
      if (staleRefreshTimer) {
        clearTimeout(staleRefreshTimer)
        staleRefreshTimer = null
      }
      if (changes) {
        for (const index of changes) {
          deadlines.set(String(index), cardDeadline(next.cards[index]))
        }
      } else {
        deadlines = KeyedDeadlines.fromUniqueEntries(cardDeadlines(next.cards))
      }
      const nextDeadline = deadlines.next
      if (Number.isFinite(nextDeadline)) {
        staleRefreshTimer = setTimeout(
          requestTopologyRefresh,
          Math.max(0, nextDeadline - Date.now() + 1)
        )
      }
    }

    let transitionGeneration = 0
    const apply = (incoming: DashboardSnapshot): void => {
      // Retain omitted icon maps to avoid cloning data URLs on every publish; opening/requesting always sends a full map.
      const next =
        incoming.repoIconsByRepoId === undefined && retainedRepoIconsRef.current
          ? { ...incoming, repoIconsByRepoId: retainedRepoIconsRef.current }
          : incoming
      if (next.repoIconsByRepoId !== undefined) {
        retainedRepoIconsRef.current = next.repoIconsByRepoId
      }
      const previous = snapshotRef.current
      const changes = dashboardCardChangesSince(next.cards, previous.cards)
      snapshotRef.current = next
      scheduleStaleRefresh(next, changes)
      const nextSignature =
        !changes ||
        changes.some((index) => next.cards[index].bucket !== previous.cards[index].bucket)
          ? columnSignature(next)
          : columnSignatureRef.current
      const layoutChanged = nextSignature !== columnSignatureRef.current
      columnSignatureRef.current = nextSignature

      const startViewTransition = document.startViewTransition?.bind(document)
      if (
        !layoutChanged ||
        documentIsHidden() ||
        prefersReducedMotion() ||
        terminalDialogIsOpen() ||
        !startViewTransition
      ) {
        setSnapshot(next)
        return
      }
      const transition = startViewTransition(() => {
        // Commit the new layout before the browser captures the next frame.
        if (snapshotRef.current === next) {
          flushSync(() => setSnapshot(next))
        }
      })
      // Starting a new transition can reject the previous one's ready promise.
      const generation = transitionGeneration + 1
      transitionGeneration = generation
      void transition.ready.catch((error: unknown) => {
        if (
          error instanceof DOMException &&
          ((error.name === 'AbortError' && generation !== transitionGeneration) ||
            (error.name === 'InvalidStateError' && documentIsHidden()))
        ) {
          return
        }
        throw error
      })
    }

    let authoritativeAt = -Infinity
    const unsubscribe = window.api.dashboard.onSnapshot((frame) => {
      if (frame.generatedAt < authoritativeAt) {
        return
      }
      authoritativeAt = frame.generatedAt
      apply(frame)
    })
    const unsubscribeStatus = window.api.agentStatus.onSet((event) => {
      if (
        typeof event.connectionId === 'string' &&
        event.receivedAt <= (transientClearWatermarks.get(event.connectionId) ?? -1)
      ) {
        return
      }
      const result = patchDashboardSnapshotFromAgentStatus(snapshotRef.current, event)
      if (!result.matched) {
        if (snapshotRef.current.generatedAt !== 0) {
          requestTopologyRefresh()
        }
        return
      }
      if (result.snapshot !== snapshotRef.current) {
        apply(result.snapshot)
      }
    })
    const unsubscribeClear = window.api.agentStatus.onClear((event) => {
      if ('transient' in event && event.transient) {
        transientClearWatermarks.set(
          event.connectionId,
          Math.max(transientClearWatermarks.get(event.connectionId) ?? -1, event.clearedAt)
        )
      }
      requestTopologyRefresh()
    })
    void window.api.dashboard.requestSnapshot()
    return () => {
      unsubscribe()
      unsubscribeStatus()
      unsubscribeClear()
      if (topologyRefreshTimer) {
        clearTimeout(topologyRefreshTimer)
      }
      if (staleRefreshTimer) {
        clearTimeout(staleRefreshTimer)
      }
    }
  }, [])

  return snapshot
}
