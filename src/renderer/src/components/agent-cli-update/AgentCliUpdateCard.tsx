import { AgentCliAutoUpdateOptInCard } from './AgentCliAutoUpdateOptInCard'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { agentCliManualUpdate } from '../../../../shared/agent-launch/installation/agent-cli-update'
import { agentCliUpdateStartable } from '../../../../shared/agent-launch/installation/agent-cli-update-runs'
import {
  runAgentCliUpdateRow,
  type AgentCliUpdateRow
} from '../status-bar/updates/AgentCliUpdateList'
import {
  agentCliUpdateCardWait,
  agentCliUpdateOfferKey,
  dismissAgentCliUpdateCardOffer,
  readAgentCliUpdateCardMemory,
  subscribeAgentCliUpdateCardMemory,
  type AgentCliUpdateCardMemory
} from './agent-cli-update-card-offer'
import {
  agentCliUpdateRowKey,
  agentCliUpdateRowsByKey,
  rowFor,
  targetPhase,
  type RunTarget
} from './agent-cli-update-card-run'
import { AgentCliUpdateToast } from './AgentCliUpdateToast'
import type { AgentCliUpdateToastItem } from './AgentCliUpdateToastList'
import { openAgentCliUpdateFailure } from './agent-cli-update-failure-modal'
import { useAgentCliUpdateGroups } from './use-agent-cli-update-groups'

// Same pause as Orca's "you're up to date" card before it leaves on its own.
const DONE_HIDE_MS = 3000
const EXIT_MS = 150

/** An Update all run, with the releases its offer showed; only those count as seen when it closes. */
type RunSession = { targets: readonly RunTarget[]; shownKeys: readonly string[] }

/** Bottom-right toast offering the user's own agent CLI updates, then following the run it starts. */
export function AgentCliUpdateCard({
  gate,
  inviteOnly = false
}: {
  gate?: 'standard' | 'invite' | 'seen'
  inviteOnly?: boolean
}): React.JSX.Element | null {
  const groups = useAgentCliUpdateGroups()
  const prefersReducedMotion = usePrefersReducedMotion()
  const allRows = useMemo(() => groups.flatMap((group) => group.rows), [groups])
  // A row Orca can only explain stays in the status bar list; a popup would offer nothing to do.
  const rows = useMemo(() => allRows.filter((row) => !row.update?.message), [allRows])
  const offerKeys = useMemo(() => rows.flatMap((row) => agentCliUpdateOfferKey(row) ?? []), [rows])
  const [memory, setMemory] = useState<AgentCliUpdateCardMemory>(readAgentCliUpdateCardMemory)
  const [clock, setClock] = useState(() => Date.now())
  const [session, setSession] = useState<RunSession | null>(null)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [exiting, setExiting] = useState(false)
  const exitTimer = useRef<number | null>(null)

  const rowsByKey = useMemo(() => agentCliUpdateRowsByKey(allRows), [allRows])
  const wait = useMemo(
    () => agentCliUpdateCardWait(offerKeys, memory, clock),
    [offerKeys, memory, clock]
  )
  const targets = session?.targets ?? []
  const phases = targets.map((target) => targetPhase(target, rowsByKey))
  const view =
    session === null
      ? 'offer'
      : phases.includes('running') || phases.includes('queued')
        ? 'updating'
        : phases.includes('failed')
          ? 'failed'
          : 'done'
  const offerRows = rows.filter((row) => row.update !== null)
  const visible = view !== 'offer' || (offerRows.length > 0 && wait === 0)

  // Sync dismissal memory written in another window so acting there clears this card immediately.
  useEffect(
    () =>
      subscribeAgentCliUpdateCardMemory((next) => {
        setMemory(next)
        setClock(Date.now())
      }),
    []
  )

  // Wakes the card once its daily wait is over; reads the real clock in case `clock` went stale.
  useEffect(() => {
    if (wait === null || wait === 0) {
      return
    }
    const timer = window.setTimeout(
      () => setClock(Date.now()),
      agentCliUpdateCardWait(offerKeys, memory, Date.now()) ?? 0
    )
    return () => window.clearTimeout(timer)
  }, [wait, offerKeys, memory])

  const close = useCallback(
    (shownKeys: readonly string[]): void => {
      const finish = (): void => {
        exitTimer.current = null
        const next = dismissAgentCliUpdateCardOffer(shownKeys)
        setMemory(next)
        setClock(next.closedAt)
        setSession(null)
        setDetailsOpen(false)
        setExiting(false)
      }
      if (prefersReducedMotion) {
        finish()
        return
      }
      if (exitTimer.current === null) {
        setExiting(true)
        exitTimer.current = window.setTimeout(finish, EXIT_MS)
      }
    },
    [prefersReducedMotion]
  )
  useEffect(
    () => () => {
      if (exitTimer.current !== null) {
        window.clearTimeout(exitTimer.current)
      }
    },
    []
  )

  const sessionShownKeys = session?.shownKeys
  useEffect(() => {
    if (view !== 'done' || !sessionShownKeys) {
      return
    }
    const timer = window.setTimeout(() => close(sessionShownKeys), DONE_HIDE_MS)
    return () => window.clearTimeout(timer)
  }, [view, close, sessionShownKeys])

  const [skipped, setSkipped] = useState<string | null>(null)
  const [claiming, setClaiming] = useState<string | null>(null)
  const local =
    (gate === 'invite' || (gate === 'seen' && claiming)) &&
    offerRows.find((row) => row.hostKey === '' && row.agent === 'claude' && row.update?.runnable)
  const candidate = local ? agentCliUpdateOfferKey(local) : null
  const finishInvite = useCallback(() => {
    setSkipped(candidate)
    setClaiming(null)
    setMemory(readAgentCliUpdateCardMemory())
    setClock(Date.now())
  }, [candidate])
  if (!visible && (candidate === null || claiming !== candidate)) {
    return null
  }
  const showInvite =
    view === 'offer' &&
    candidate !== null &&
    candidate !== skipped &&
    (claiming === candidate || (gate === 'invite' && !memory.seen.includes(candidate)))
  if (showInvite) {
    return (
      <AgentCliAutoUpdateOptInCard
        key={candidate}
        offerKey={candidate}
        onClaim={setClaiming}
        onFinish={finishInvite}
      />
    )
  }
  if (!visible || inviteOnly) {
    return null
  }
  const startable = offerRows.filter(agentCliUpdateStartable)
  const hostLabels = new Map(groups.map((group) => [group.hostKey, group.label]))
  const startAll = (): void => {
    const next = dismissAgentCliUpdateCardOffer(offerKeys)
    setMemory(next)
    setClock(next.closedAt)
    setSession({
      shownKeys: offerKeys,
      targets: startable.flatMap((row) =>
        row.update
          ? [
              {
                hostKey: row.hostKey,
                hostLabel: hostLabels.get(row.hostKey) ?? null,
                agent: row.agent,
                from: row.update.installedVersion,
                to: row.update.latestVersion
              }
            ]
          : []
      )
    })
    startable.forEach(runAgentCliUpdateRow)
  }
  const retry = (target: RunTarget): void => {
    const row = rowFor(target, rowsByKey)
    // A target whose install turned unwritable since it started has nothing to retry.
    if (row && !row.update?.message) {
      runAgentCliUpdateRow(row)
    }
  }
  const retryFailed = (): void =>
    targets.forEach((target, index) => {
      if (phases[index] === 'failed') {
        retry(target)
      }
    })
  const failure =
    (hostKey: string, agent: AgentCliUpdateRow['agent'], tryAgain: () => void) => () =>
      openAgentCliUpdateFailure({ hostKey, agent, tryAgain })
  // Built only while the list is mounted, so a collapsed card builds no rows.
  const items = (): AgentCliUpdateToastItem[] =>
    view === 'offer'
      ? offerRows.flatMap((row) =>
          row.update
            ? [
                {
                  key: agentCliUpdateRowKey(row),
                  hostLabel: hostLabels.get(row.hostKey) ?? null,
                  agent: row.agent,
                  from: row.update.installedVersion,
                  to: row.update.latestVersion,
                  status: row.run?.phase ?? 'idle',
                  manual: agentCliManualUpdate(row.update),
                  onOpenFailure: failure(row.hostKey, row.agent, () => runAgentCliUpdateRow(row))
                }
              ]
            : []
        )
      : targets.map((target, index) => ({
          key: agentCliUpdateRowKey(target),
          hostLabel: target.hostLabel,
          agent: target.agent,
          from: target.from,
          to: target.to,
          status: phases[index] ?? 'done',
          manual: null,
          onOpenFailure: failure(target.hostKey, target.agent, () => retry(target))
        }))
  const closeShown = (): void => close(session?.shownKeys ?? offerKeys)
  // Scoped to the card like Orca's update card: a global Escape would also fire for terminals and chats.
  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key !== 'Escape') {
      return
    }
    event.preventDefault()
    closeShown()
  }

  return (
    // Inert while fading out: an action started then would be undone when the close finishes.
    <div
      inert={exiting}
      className={
        prefersReducedMotion
          ? undefined
          : exiting
            ? 'animate-update-card-exit'
            : 'animate-update-card-enter'
      }
    >
      <AgentCliUpdateToast
        view={view}
        total={view === 'offer' ? startable.length || offerRows.length : targets.length}
        settled={phases.filter((phase) => phase === 'done' || phase === 'failed').length}
        failed={phases.filter((phase) => phase === 'failed').length}
        retryable={
          targets.filter(
            (target, index) =>
              phases[index] === 'failed' && !rowFor(target, rowsByKey)?.update?.message
          ).length
        }
        canUpdate={startable.length > 0}
        items={items}
        listOpen={detailsOpen}
        onToggleList={() => setDetailsOpen((open) => !open)}
        onClose={closeShown}
        onUpdate={startAll}
        onRetry={retryFailed}
        onKeyDown={onKeyDown}
      />
    </div>
  )
}
