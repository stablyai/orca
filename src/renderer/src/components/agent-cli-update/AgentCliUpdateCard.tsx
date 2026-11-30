import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { getRuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  agentCliUpdateHostFlagsKey,
  agentCliUpdateHostTarget,
  parseAgentCliUpdateHostFlags
} from '@/store/slices/runtime-host-updates/agent-cli-updates'
import {
  agentCliUpdateBusy,
  agentCliUpdateStartable
} from '../../../../shared/agent-launch/installation/agent-cli-update-runs'
import {
  runAgentCliUpdateRow,
  type AgentCliUpdateRow
} from '../status-bar/updates/AgentCliUpdateList'
import {
  agentCliUpdateCardWait,
  agentCliUpdateOfferKey,
  readAgentCliUpdateCardMemory,
  writeAgentCliUpdateCardMemory
} from './agent-cli-update-card-offer'
import {
  agentCliUpdateRowKey,
  agentCliUpdateRowsByKey,
  buildAgentCliUpdateToastItems,
  targetPhase,
  type RunTarget
} from './agent-cli-update-card-run'
import { AgentCliUpdateToast } from './AgentCliUpdateToast'
import { openAgentCliUpdateFailure } from './agent-cli-update-failure-modal'
import { useAgentCliUpdateCardInteraction } from './use-agent-cli-update-card-interaction'
import { useAgentCliUpdateGroups } from './use-agent-cli-update-groups'
import { useAgentCliUpdatePopoverOpen } from './agent-cli-update-popover-open'

const EXIT_MS = 150

function runOfferKey(row: AgentCliUpdateRow): string {
  return `${agentCliUpdateOfferKey(row) ?? agentCliUpdateRowKey(row)}\n${row.run?.attempt ?? ''}`
}
type RunSession = { targets: readonly RunTarget[]; shownKeys: readonly string[] }

export function AgentCliUpdateCard(): React.JSX.Element | null {
  const groups = useAgentCliUpdateGroups()
  const hosts = useAppStore((s) => s.agentCliUpdates)
  // One string of each update host's flags, not the fleet status map: other hosts' status is noise here.
  const hostFlagsKey = useAppStore(agentCliUpdateHostFlagsKey)
  const popoverOpen = useAgentCliUpdatePopoverOpen()
  const statusBarVisible = useAppStore((s) => s.statusBarVisible)
  const prefersReducedMotion = usePrefersReducedMotion()
  const [memory, setMemory] = useState(readAgentCliUpdateCardMemory)
  const [clock, setClock] = useState(() => Date.now())
  const [session, setSession] = useState<RunSession | null>(null)
  const [closed, setClosed] = useState(false)
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set())
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [checking, setChecking] = useState(false)
  const [exiting, setExiting] = useState(false)
  const exitTimer = useRef<number | null>(null)
  const hostFlags = useMemo(() => parseAgentCliUpdateHostFlags(hostFlagsKey), [hostFlagsKey])
  const online = useMemo(() => (key: string) => hostFlags.get(key)?.online === true, [hostFlags])
  const rows = useMemo(() => groups.flatMap((group) => group.rows), [groups])
  const rowsByKey = useMemo(() => agentCliUpdateRowsByKey(rows), [rows])
  const offerRows = useMemo(
    () =>
      rows.filter(
        (row) =>
          row.update &&
          (row.update.runnable || row.update.command) &&
          hostFlags.get(row.hostKey)?.eligible === true &&
          !dismissed.has(runOfferKey(row))
      ),
    [rows, hostFlags, dismissed]
  )
  const offerKeys = useMemo(
    () => offerRows.flatMap((row) => agentCliUpdateOfferKey(row) ?? []),
    [offerRows]
  )
  const wait = useMemo(
    () => agentCliUpdateCardWait(offerKeys, memory, clock),
    [offerKeys, memory, clock]
  )
  const targets = session?.targets ?? []
  const phases = targets.map((target) => targetPhase(target, hosts, online))
  const startable = offerRows.filter(agentCliUpdateStartable)
  const busy = offerRows.filter(agentCliUpdateBusy)
  const view = session
    ? phases.some((phase) => phase === 'running' || phase === 'queued')
      ? 'updating'
      : phases.every((phase) => phase === 'done')
        ? 'done'
        : 'failed'
    : !startable.length && busy.length
      ? 'updating'
      : 'offer'
  const retryable = targets.filter((target, index) => {
    const row = rowsByKey.get(agentCliUpdateRowKey(target))
    return (
      phases[index] === 'failed' && row && online(target.hostKey) && agentCliUpdateStartable(row)
    )
  })
  const checkTargets = targets.filter((target, index) => {
    const phase = phases[index]
    // Contact refused or the host removed: no Check, so the card never offers a call the store drops.
    if (hostFlags.get(target.hostKey)?.checkable !== true) {
      return false
    }
    if (phase === 'unknown' || phase === 'blocked') {
      return true
    }
    if (
      phase !== 'offline' ||
      !target.registration ||
      getRuntimeEnvironmentRegistration(target.hostKey) !== target.registration
    ) {
      return false
    }
    const run = hosts.get(target.hostKey)?.runs[target.agent]
    return (
      run?.attempt === target.attempt && run?.phase === 'failed' && (run.unknown || run.blocked)
    )
  })
  const visible =
    !popoverOpen && (session ? !closed : offerRows.length > 0 && wait === 0 && !closed)
  const manualOnly =
    view === 'offer' &&
    offerRows.length > 0 &&
    offerRows.every((row) => row.update && !row.update.runnable && row.update.command)
  const hostLabels = useMemo(
    () => new Map(groups.map((group) => [group.hostKey, group.label])),
    [groups]
  )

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
  useEffect(
    () => () => {
      if (exitTimer.current !== null) {
        window.clearTimeout(exitTimer.current)
      }
    },
    []
  )

  const dismissShownOffers = useCallback(() => {
    const shown = new Set(session?.shownKeys)
    const keys = rows.flatMap((row) => {
      const key = agentCliUpdateOfferKey(row)
      return key && shown.has(key) ? [runOfferKey(row)] : []
    })
    setDismissed((previous) => new Set([...previous, ...keys].slice(-256)))
  }, [rows, session])

  useEffect(() => {
    if (!closed || !session || view === 'updating') {
      return
    }
    if (view === 'failed' && !statusBarVisible) {
      setClosed(false)
    } else {
      if (view === 'done') {
        dismissShownOffers()
      } else if (view === 'failed') {
        const keys = session.targets.flatMap((target) => {
          const row = rowsByKey.get(agentCliUpdateRowKey(target))
          return row ? [runOfferKey(row)] : []
        })
        setDismissed((previous) => new Set([...previous, ...keys].slice(-256)))
      }
      setSession(null)
      setClosed(false)
    }
  }, [closed, dismissShownOffers, rowsByKey, session, statusBarVisible, view])

  const finishDone = useCallback(() => {
    dismissShownOffers()
    setSession(null)
  }, [dismissShownOffers])
  const primary =
    view === 'failed'
      ? retryable.length
        ? 'retry'
        : checkTargets.length
          ? 'check'
          : null
      : view === 'offer' && startable.length
        ? 'update'
        : null
  const interaction = useAgentCliUpdateCardInteraction(
    view,
    primary,
    visible,
    detailsOpen,
    finishDone,
    () => setDetailsOpen(false)
  )

  if (!visible) {
    return null
  }

  const start = (
    selected: readonly Pick<AgentCliUpdateRow, 'hostKey' | 'agent'>[],
    previous: readonly RunTarget[] = []
  ): void => {
    const next = new Map(previous.map((target) => [agentCliUpdateRowKey(target), target]))
    let admitted = false
    for (const row of selected) {
      const started = runAgentCliUpdateRow(row)
      if (!started) {
        continue
      }
      admitted = true
      const { update, attempt } = started
      next.set(agentCliUpdateRowKey(row), {
        hostKey: row.hostKey,
        hostLabel: hostLabels.get(row.hostKey) ?? null,
        agent: row.agent,
        from: update.installedVersion,
        to: update.latestVersion,
        attempt,
        registration: row.hostKey ? getRuntimeEnvironmentRegistration(row.hostKey) : undefined
      })
    }
    if (admitted) {
      setSession({ shownKeys: session?.shownKeys ?? offerKeys, targets: [...next.values()] })
    }
  }

  const close = (later: boolean): void => {
    if (!later && view === 'done') {
      dismissShownOffers()
    } else if (!later && (session || view === 'updating')) {
      const keys = session
        ? targets.flatMap((target) => {
            const row = rowsByKey.get(agentCliUpdateRowKey(target))
            return row && row.run?.attempt === target.attempt ? [runOfferKey(row)] : []
          })
        : busy.map(runOfferKey)
      setDismissed((previous) => new Set([...previous, ...keys].slice(-256)))
    }
    if (later) {
      setMemory(writeAgentCliUpdateCardMemory(session?.shownKeys ?? offerKeys))
    }
    const finish = (): void => {
      exitTimer.current = null
      setDetailsOpen(false)
      setExiting(false)
      interaction.reset()
      if (!later && view === 'updating' && session) {
        setClosed(true)
      } else {
        setSession(null)
        setClosed(false)
      }
    }
    if (prefersReducedMotion) {
      finish()
    } else if (exitTimer.current === null) {
      setExiting(true)
      exitTimer.current = window.setTimeout(finish, EXIT_MS)
    }
  }

  const refresh = (hostKeys: readonly string[], explicit = false): Promise<void[]> => {
    const { checkAgentCliUpdatesOnOpen } = useAppStore.getState()
    return Promise.all(
      [...new Set(hostKeys)].map((key) =>
        checkAgentCliUpdatesOnOpen(agentCliUpdateHostTarget(key), explicit)
      )
    )
  }
  const onCheck = (): void => {
    if (checking) {
      return
    }
    setChecking(true)
    void refresh(
      checkTargets.map((target) => target.hostKey),
      true
    ).finally(() => setChecking(false))
  }
  const failure = (row: { hostKey: string; agent: AgentCliUpdateRow['agent'] }) => () => {
    openAgentCliUpdateFailure({
      hostKey: row.hostKey,
      agent: row.agent,
      tryAgain: () => start([row], targets)
    })
  }
  return (
    <div
      {...interaction.surface}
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
        total={session ? targets.length : view === 'updating' ? busy.length : offerRows.length}
        settled={
          session ? phases.filter((phase) => phase !== 'running' && phase !== 'queued').length : 0
        }
        failed={phases.filter((phase) => phase !== 'done').length}
        canUpdate={startable.length > 0}
        updateCount={startable.length}
        retryCount={retryable.length}
        manualOnly={manualOnly}
        canCheck={checkTargets.length > 0}
        checking={checking}
        items={() =>
          buildAgentCliUpdateToastItems(offerRows, targets, phases, rowsByKey, hostLabels, failure)
        }
        listOpen={detailsOpen}
        onToggleList={() => {
          setDetailsOpen(!detailsOpen)
          if (!detailsOpen) {
            void refresh(offerRows.map((row) => row.hostKey))
          }
        }}
        onClose={() => close(false)}
        onLater={() => close(true)}
        onUpdate={() => start(startable)}
        onRetry={() =>
          start(
            retryable.flatMap((target) => rowsByKey.get(agentCliUpdateRowKey(target)) ?? []),
            targets
          )
        }
        onCheck={onCheck}
        onKeyDown={interaction.onKeyDown}
      />
    </div>
  )
}
