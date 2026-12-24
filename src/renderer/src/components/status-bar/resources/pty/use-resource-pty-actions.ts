import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  PtyFencedTerminationOutcome,
  PtyFencedTerminationRequest
} from '../../../../../../shared/terminal/pty/lifecycle/pty-fenced-termination'
import { resourcePtyGroupKey, type ResourcePtyRow } from './resource-pty-view-model'
import type { useResourceSessionInventory } from '../inventory/use-resource-session-inventory'
import { useMountedRef } from '@/hooks/useMountedRef'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { ResourcePtyActionStatus, type ResourcePtyEndError } from './resource-pty-action-status'
import * as endAllTelemetry from './resource-pty-end-all-telemetry'

const COMPLETION_FLUSH_MS = 50
const MAX_CONCURRENT_TERMINATIONS = 4

type TerminationTarget = { identity: string; request: PtyFencedTerminationRequest }
type TerminationBatch = {
  pending: number
  unpublished: number
  resolve: () => void
  endAll?: ReturnType<typeof endAllTelemetry.createEndAllTelemetryTracker>
}
type QueuedTermination = TerminationTarget & { batch: TerminationBatch; protectAgent: boolean }
type TerminationCompletion = QueuedTermination & { remove: boolean; error?: ResourcePtyEndError }

export function ptyTerminationReason(
  reason: ResourcePtyEndError,
  t: Translate = translate
): string {
  switch (reason) {
    case 'agent_running':
      return t('resourceManager.pty.agentRunning', 'Agent running')
    case 'running_work':
      return t('resourceManager.pty.workStarted', 'Work started. Use End all again to review.')
    case 'claimed':
      return t(
        'resourceManager.pty.claimed',
        'An agent now owns this terminal. Refresh before trying again.'
      )
    case 'attached':
      return t(
        'resourceManager.pty.attached',
        'A client is now attached to this terminal. Refresh before trying again.'
      )
    case 'unsupported':
      return t(
        'resourceManager.pty.endUnsupported',
        'End is unavailable for this terminal. Its host does not support the required safety checks. Close it from its tab or on its host.'
      )
    case 'replaced':
    case 'unverifiable':
      return t(
        'resourceManager.pty.unverifiableEnd',
        'Unverifiable: the host could not confirm the result. The terminal may still be running.'
      )
  }
}

export function useResourcePtyActions(inventory: ReturnType<typeof useResourceSessionInventory>) {
  const [status] = useState(() => new ResourcePtyActionStatus())
  const completions = useRef<TerminationCompletion[]>([])
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const queue = useRef<{ items: QueuedTermination[]; head: number; active: number }>({
    items: [],
    head: 0,
    active: 0
  })
  const mounted = useMountedRef()
  const { removeSessions, invalidate, hasSession, subscribeRemoval } = inventory
  const unverifiable = inventory.sessionsError || inventory.rereading
  useEffect(
    () => subscribeRemoval(status.retireError, status.hasRefusals),
    [status, subscribeRemoval]
  )
  const flushCompletions = useCallback(() => {
    if (flushTimer.current !== null) {
      clearTimeout(flushTimer.current)
      flushTimer.current = null
    }
    const completed = completions.current
    if (completed.length === 0) {
      return
    }
    completions.current = []
    const removed: { id: string; incarnationId: string }[] = []
    for (const completion of completed) {
      if (completion.remove) {
        removed.push({
          id: completion.request.id,
          incarnationId: completion.request.expectedIncarnationId
        })
      }
    }
    if (removed.length > 0) {
      removeSessions(removed)
    }
    status.complete(completed, hasSession)
    for (const completion of completed) {
      completion.batch.unpublished -= 1
      if (completion.batch.unpublished === 0) {
        completion.batch.resolve()
      }
    }
  }, [hasSession, removeSessions, status])
  useEffect(() => () => flushCompletions(), [flushCompletions])

  const terminate = useCallback(
    async (target: QueuedTermination): Promise<void> => {
      const completion: TerminationCompletion = { ...target, remove: false }
      let outcome: PtyFencedTerminationOutcome | 'ipc_error' = 'ipc_error'
      try {
        const result = await window.api.pty.killFenced(target.request)
        outcome = result
        if (
          result.outcome === 'ended' ||
          result.outcome === 'already_exited' ||
          (result.outcome === 'refused' && result.reason === 'replaced')
        ) {
          completion.remove = true
        } else if (result.outcome === 'refused') {
          completion.error =
            target.protectAgent && result.reason === 'claimed' ? 'agent_running' : result.reason
        }
      } catch {
        completion.error = 'unverifiable'
      }
      completions.current.push(completion)
      target.batch.pending -= 1
      if (target.batch.endAll) {
        target.batch.endAll.record(outcome)
        if (target.batch.pending === 0) {
          target.batch.endAll.emit()
        }
      }
      if (mounted.current) {
        if (flushTimer.current === null) {
          flushTimer.current = setTimeout(flushCompletions, COMPLETION_FLUSH_MS)
        }
      } else if (target.batch.pending === 0) {
        flushCompletions()
      }
    },
    [flushCompletions, mounted]
  )

  const drain = useCallback(
    function drain(): void {
      const pending = queue.current
      while (pending.active < MAX_CONCURRENT_TERMINATIONS && pending.head < pending.items.length) {
        // Why: oxc React Compiler 0.152 emits a member postfix update used as a value as a prefix one.
        const target = pending.items[pending.head]!
        pending.head += 1
        pending.active += 1
        void terminate(target).finally(() => {
          pending.active -= 1
          drain()
        })
      }
      if (pending.head === pending.items.length) {
        pending.items = []
        pending.head = 0
      } else if (pending.head >= 1024 && pending.head * 2 >= pending.items.length) {
        pending.items = pending.items.slice(pending.head)
        pending.head = 0
      }
      if (pending.active === 0) {
        flushCompletions()
        invalidate()
      }
    },
    [flushCompletions, invalidate, terminate]
  )
  const endMany = useCallback(
    async (
      rows: readonly ResourcePtyRow[],
      options: { idle?: boolean; protectAgents?: boolean; endAll?: { askedFirst: boolean } } = {}
    ): Promise<void> => {
      if (unverifiable || !mounted.current) {
        if (options.endAll && unverifiable && rows.length > 0) {
          endAllTelemetry.trackTerminalEndAllNotStarted(
            inventory.rereading,
            options.endAll.askedFirst
          )
        }
        return
      }
      const targets: TerminationTarget[] = []
      const idleCheckSinceMs = options.idle ? Date.now() : undefined
      const protectAgent = options.protectAgents === true
      const identities = new Set<string>()
      for (const row of rows) {
        if (
          !canEndResourcePty(row) ||
          !row.session.incarnationId ||
          !status.isSelectable(row.identity) ||
          identities.has(row.identity)
        ) {
          continue
        }
        identities.add(row.identity)
        targets.push({
          identity: row.identity,
          request: {
            id: row.session.id,
            expectedIncarnationId: row.session.incarnationId,
            requireNoAgentOwner: protectAgent || row.session.agentOwnership === 'absent',
            requireUnattached: row.binding === 'unbound',
            ...(idleCheckSinceMs === undefined ? {} : { requireIdle: true, idleCheckSinceMs })
          }
        })
      }
      if (targets.length === 0) {
        return
      }
      status.start([...identities])
      await new Promise<void>((resolve) => {
        const batch: TerminationBatch = {
          pending: targets.length,
          unpublished: targets.length,
          resolve,
          ...(options.endAll
            ? { endAll: endAllTelemetry.createEndAllTelemetryTracker(options.endAll.askedFirst) }
            : {})
        }
        for (const target of targets) {
          queue.current.items.push({ ...target, batch, protectAgent })
        }
        drain()
      })
    },
    [drain, inventory.rereading, mounted, unverifiable, status]
  )
  const end = useCallback((row: ResourcePtyRow): void => void endMany([row]), [endMany])
  return { status, end, endMany }
}

export function canEndResourcePty(row: ResourcePtyRow): boolean {
  return (
    !!row.session.incarnationId &&
    !!row.session.fencedTermination &&
    !row.session.exiting &&
    !row.session.heldByOtherWindow
  )
}

/** A PTY whose tab moved to another workspace during an End all check or dialog is no longer its target. */
export function canEndResourcePtyInGroup(
  row: ResourcePtyRow | undefined,
  groupKey: string
): boolean {
  return !!row && resourcePtyGroupKey(row) === groupKey && canEndResourcePty(row)
}
