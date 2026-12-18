// Stateful hook composing host discovery and action callbacks for Bot Settings › Computer migration.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotMigrationQuiescenceBlocker } from '../../../../../../shared/bots/bot-migration'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type {
  BotMoveHostJournalView,
  BotMovePreflightResult,
  BotMoveStageResult
} from '../../../../../../shared/rpc-contract/bots-move-params'
import {
  computeRawMoveTargets,
  errorMessage,
  evaluateCandidateTargets,
  makeMoveEndpoint,
  type DestHostStateEntry
} from './bot-move-targets'
import { useBotMoveActions } from './useBotMoveActions'

export type StagedMoveState = {
  destHostId: ExecutionHostId
  moveId: string
  manifestDigest: string
  transferToken: string
  stageResult: BotMoveStageResult
}

export type UncertainMoveState = {
  moveId: string
  destHostId: ExecutionHostId | null
  message: string
  afterFinalize: boolean
}

export function useBotComputerMove(bot: Bot, onDeleted?: () => void) {
  const t = useTranslate()
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeStatusByEnvironmentId = useRuntimeStatusByEnvironmentId()
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const hostLabelOverrides = useAppStoreKey(
    'settings',
    (settings) => settings?.hostSettingOverrides
  )

  const [sourcePreflight, setSourcePreflight] = useState<BotMovePreflightResult | null>(null)
  const [sourcePreflightError, setSourcePreflightError] = useState<string | null>(null)
  const [sourceEntries, setSourceEntries] = useState<BotMoveHostJournalView[]>([])
  const [destHostStates, setDestHostStates] = useState<DestHostStateEntry[]>([])
  const [loadingHosts, setLoadingHosts] = useState(false)
  const loadGenRef = useRef(0)

  const [pickedDestHostId, setPickedDestHostId] = useState<ExecutionHostId | null>(null)
  const [destinationNameDraft, setDestinationNameDraft] = useState<string | null>(null)
  const [allowIdRemap, setAllowIdRemap] = useState(false)
  const [workspaceChoices, setWorkspaceChoices] = useState<Record<string, string>>({})

  const [busyPhase, setBusyPhase] = useState<string | null>(null)
  const [progressNote, setProgressNote] = useState<string | null>(null)
  const [stageError, setStageError] = useState<string | null>(null)
  const [blockers, setBlockers] = useState<BotMigrationQuiescenceBlocker[]>([])
  const [staged, setStaged] = useState<StagedMoveState | null>(null)
  const [uncertainMove, setUncertainMove] = useState<UncertainMoveState | null>(null)
  const [deleteConfirmName, setDeleteConfirmName] = useState('')
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [dismissingChecklist, setDismissingChecklist] = useState(false)

  const destinationNameInput = destinationNameDraft ?? bot.name

  const rawTargets = useMemo(
    () =>
      computeRawMoveTargets({
        sourceHostId: bot.hostId,
        sshTargetLabels,
        runtimeEnvironments,
        runtimeStatusByEnvironmentId,
        hostLabelOverrides,
        t
      }),
    [
      bot.hostId,
      hostLabelOverrides,
      runtimeEnvironments,
      runtimeStatusByEnvironmentId,
      sshTargetLabels,
      t
    ]
  )

  const loadHostState = useCallback(async () => {
    const gen = ++loadGenRef.current
    setLoadingHosts(true)
    try {
      const source = makeMoveEndpoint(bot.hostId)
      const [preflightOutcome, stateRes] = await Promise.all([
        source
          .preflight({ botId: bot.id })
          .then((res) => ({ ok: true as const, res }))
          .catch((error: unknown) => ({ ok: false as const, error: errorMessage(error) })),
        source.state({ botId: bot.id }).catch(() => null)
      ])
      if (loadGenRef.current !== gen) {
        return
      }
      if (preflightOutcome.ok) {
        setSourcePreflight(preflightOutcome.res)
        setSourcePreflightError(null)
      } else {
        setSourcePreflight(null)
        setSourcePreflightError(preflightOutcome.error)
      }
      if (stateRes) {
        setSourceEntries(stateRes.entries)
      }

      const onlineTargets = rawTargets.filter(
        (target) => !target.offline && !target.missingCapability
      )
      const probed = await Promise.all(
        onlineTargets.map(async (target): Promise<DestHostStateEntry | null> => {
          const res = await makeMoveEndpoint(target.hostId)
            .state({})
            .catch(() => null)
          return res ? { hostId: target.hostId, state: res } : null
        })
      )
      if (loadGenRef.current !== gen) {
        return
      }
      setDestHostStates(probed.filter((entry): entry is DestHostStateEntry => entry !== null))
    } finally {
      if (loadGenRef.current === gen) {
        setLoadingHosts(false)
      }
    }
  }, [bot.hostId, bot.id, rawTargets])

  useEffect(() => {
    void loadHostState()
  }, [loadHostState])

  const targets = useMemo(
    () =>
      evaluateCandidateTargets({
        rawTargets,
        destHostStates,
        loadingHosts,
        sourcePreflight,
        t
      }),
    [destHostStates, loadingHosts, rawTargets, sourcePreflight, t]
  )

  const compatibleTargets = useMemo(
    () => targets.filter((entry) => entry.blockedReason === null && entry.hostSummary !== null),
    [targets]
  )

  const selectedTarget =
    pickedDestHostId !== null
      ? (targets.find((entry) => entry.hostId === pickedDestHostId) ?? null)
      : (compatibleTargets[0] ?? targets[0] ?? null)
  const selectedDestHostId = selectedTarget?.hostId ?? null

  const selectDestHostId = useCallback((hostId: ExecutionHostId) => {
    setPickedDestHostId(hostId)
    setBlockers([])
    setStageError(null)
  }, [])

  const activeSourceJournal = useMemo(
    () =>
      sourceEntries.find((entry) => entry.role === 'source' && entry.phase !== 'aborted') ?? null,
    [sourceEntries]
  )

  const activeDestJournal = useMemo(
    () =>
      sourceEntries.find(
        (entry) =>
          entry.role === 'destination' &&
          entry.destinationBotId === bot.id &&
          entry.phase !== 'aborted' &&
          entry.phase !== 'completed'
      ) ?? null,
    [bot.id, sourceEntries]
  )

  const matchingDestForActiveSource = useMemo(() => {
    if (!activeSourceJournal) {
      return null
    }
    for (const { hostId, state } of destHostStates) {
      if (state.host.installationId === activeSourceJournal.destinationInstallationId) {
        const destEntry = state.entries.find((e) => e.moveId === activeSourceJournal.moveId)
        return { hostId, state, destEntry: destEntry ?? null }
      }
    }
    return null
  }, [activeSourceJournal, destHostStates])

  const matchingSourceForActiveDest = useMemo(() => {
    if (!activeDestJournal) {
      return null
    }
    for (const { hostId, state } of destHostStates) {
      if (state.host.installationId === activeDestJournal.sourceInstallationId) {
        const srcEntry = state.entries.find((e) => e.moveId === activeDestJournal.moveId)
        return { hostId, state, srcEntry: srcEntry ?? null }
      }
    }
    return null
  }, [activeDestJournal, destHostStates])

  const isConfirmingDest =
    Boolean(activeDestJournal) ||
    (bot.move?.phase === 'confirming' && bot.move.destinationBotId === bot.id)

  const recoverySourceHostId: ExecutionHostId | null = isConfirmingDest
    ? (matchingSourceForActiveDest?.hostId ?? null)
    : bot.hostId
  const recoveryDestHostId: ExecutionHostId | null = isConfirmingDest
    ? bot.hostId
    : (matchingDestForActiveSource?.hostId ?? uncertainMove?.destHostId ?? null)
  const recoverySourceBotId = activeDestJournal?.sourceBotId ?? bot.move?.sourceBotId ?? bot.id
  const canAbortSourceWithoutDest =
    !isConfirmingDest &&
    !uncertainMove &&
    activeSourceJournal?.phase === 'paused-moving' &&
    bot.move?.phase === 'paused-moving'

  const actions = useBotMoveActions({
    bot,
    t,
    targets,
    selectedTarget,
    destinationNameInput,
    allowIdRemap,
    workspaceChoices,
    staged,
    recoverySourceHostId,
    recoverySourceBotId,
    canAbortSourceWithoutDest,
    deleteConfirmName,
    onDeleted,
    loadHostState,
    setBusyPhase,
    setProgressNote,
    setStageError,
    setBlockers,
    setWorkspaceChoices,
    setStaged,
    setUncertainMove,
    setDismissingChecklist
  })

  return {
    sourcePreflight,
    sourcePreflightError,
    loadingHosts,
    loadHostState,
    targets,
    compatibleTargets,
    selectedDestHostId,
    setPickedDestHostId: selectDestHostId,
    selectedTarget,
    destinationNameInput,
    setDestinationNameDraft,
    allowIdRemap,
    setAllowIdRemap,
    workspaceChoices,
    busyPhase,
    progressNote,
    stageError,
    blockers,
    staged,
    uncertainMove,
    deleteConfirmName,
    setDeleteConfirmName,
    showDeleteConfirm,
    setShowDeleteConfirm,
    dismissingChecklist,
    matchingDestForActiveSource,
    recoverySourceHostId,
    recoveryDestHostId,
    canAbortSourceWithoutDest,
    ...actions
  }
}
