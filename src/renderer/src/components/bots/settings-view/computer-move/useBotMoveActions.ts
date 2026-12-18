// Action callbacks driving stage, confirm, abort/restore, recovery finish, delete retired copy, and checklist dismiss.
import { useCallback } from 'react'
import { toast } from 'sonner'
import { refreshBotHost } from '@/lib/bot-host-refresh'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotMigrationQuiescenceBlocker } from '../../../../../../shared/bots/bot-migration'
import { BotMoveUncertainFinalizationError } from '../../../../../../shared/bots/bot-migration-coordinator'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { performBotMoveConfirm, performBotMoveStage } from './bot-move-operations'
import {
  buildWorkspaceResolutions,
  errorMessage,
  makeMoveEndpoint,
  type CandidateTargetHost,
  type MoveTranslateFn
} from './bot-move-targets'
import type { StagedMoveState, UncertainMoveState } from './useBotComputerMove'
import { useBotMoveRecoveryActions } from './useBotMoveRecoveryActions'

export function useBotMoveActions(args: {
  bot: Bot
  t: MoveTranslateFn
  targets: readonly CandidateTargetHost[]
  selectedTarget: CandidateTargetHost | null
  destinationNameInput: string
  allowIdRemap: boolean
  workspaceChoices: Record<string, string>
  staged: StagedMoveState | null
  recoverySourceHostId: ExecutionHostId | null
  recoverySourceBotId: string
  canAbortSourceWithoutDest: boolean
  deleteConfirmName: string
  onDeleted?: () => void
  loadHostState: () => Promise<void>
  setBusyPhase: (phase: string | null) => void
  setProgressNote: (note: string | null) => void
  setStageError: (error: string | null) => void
  setBlockers: (blockers: BotMigrationQuiescenceBlocker[]) => void
  setWorkspaceChoices: (choices: Record<string, string>) => void
  setStaged: (
    next: StagedMoveState | null | ((curr: StagedMoveState | null) => StagedMoveState | null)
  ) => void
  setUncertainMove: (next: UncertainMoveState | null) => void
  setDismissingChecklist: (loading: boolean) => void
}) {
  const {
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
  } = args

  const startStage = useCallback(
    async (stopActiveWork = false) => {
      if (!selectedTarget || selectedTarget.blockedReason !== null || !selectedTarget.hostSummary) {
        return
      }
      setBusyPhase('staging')
      setBlockers([])
      setStageError(null)
      setUncertainMove(null)
      setProgressNote(t('bots.move.progressPreparing', 'Checking active work and snapshotting…'))
      try {
        const outcome = await performBotMoveStage({
          bot,
          destTarget: selectedTarget,
          stopActiveWork,
          destinationNameInput,
          allowIdRemap,
          t,
          setProgressNote
        })
        if (outcome.kind === 'blocked') {
          setBlockers(outcome.blockers)
          setProgressNote(null)
          return
        }
        setWorkspaceChoices(outcome.initialChoices)
        setStaged(outcome.staged)
        if (outcome.verifyError) {
          toast.error(outcome.verifyError)
        }
        setProgressNote(null)
        await Promise.allSettled([refreshBotHost(bot.hostId), loadHostState()])
      } catch (error) {
        const msg = errorMessage(error)
        setStageError(msg)
        toast.error(msg)
        setProgressNote(null)
        await Promise.allSettled([refreshBotHost(bot.hostId), loadHostState()])
      } finally {
        setBusyPhase(null)
      }
    },
    [
      allowIdRemap,
      bot,
      destinationNameInput,
      loadHostState,
      selectedTarget,
      setBlockers,
      setBusyPhase,
      setProgressNote,
      setStageError,
      setStaged,
      setUncertainMove,
      setWorkspaceChoices,
      t
    ]
  )

  const handleWorkspaceResolutionChange = useCallback(
    async (sourceWorkspaceId: string, value: string) => {
      const next = { ...workspaceChoices, [sourceWorkspaceId]: value }
      setWorkspaceChoices(next)
      if (!staged) {
        return
      }
      try {
        const verified = await makeMoveEndpoint(staged.destHostId).verify({
          transferToken: staged.transferToken,
          moveId: staged.moveId,
          manifestDigest: staged.manifestDigest,
          workspaceResolutions: buildWorkspaceResolutions(next, staged.stageResult)
        })
        setStaged((curr) => (curr ? { ...curr, stageResult: verified } : null))
      } catch (error) {
        toast.error(errorMessage(error))
      }
    },
    [setStaged, setWorkspaceChoices, staged, workspaceChoices]
  )

  const handleConfirmMove = useCallback(async () => {
    if (!staged) {
      return
    }
    const destTarget = targets.find((e) => e.hostId === staged.destHostId)
    if (!destTarget?.hostSummary) {
      return
    }
    setBusyPhase('confirming')
    setProgressNote(t('bots.move.progressConfirming', 'Committing bot on destination…'))
    try {
      const result = await performBotMoveConfirm({
        bot,
        staged,
        destTarget,
        destinationNameInput,
        allowIdRemap,
        workspaceChoices,
        t,
        setProgressNote
      })
      toast.success(
        t('bots.move.completedToast', 'Moved {{name}} to {{dest}}', {
          name: result.receipt.destinationBotName,
          dest: destTarget.label
        })
      )
      setStaged(null)
      setUncertainMove(null)
      setProgressNote(null)
      await Promise.allSettled([refreshBotHost(bot.hostId), loadHostState()])
    } catch (error) {
      if (error instanceof BotMoveUncertainFinalizationError) {
        setUncertainMove({
          moveId: error.moveId,
          destHostId: staged.destHostId,
          message: error.message,
          afterFinalize: error.stage === 'after-finalize'
        })
        setStaged(null)
      }
      toast.error(errorMessage(error))
      setProgressNote(null)
      await Promise.allSettled([
        refreshBotHost(bot.hostId),
        refreshBotHost(staged.destHostId),
        loadHostState()
      ])
    } finally {
      setBusyPhase(null)
    }
  }, [
    allowIdRemap,
    bot,
    destinationNameInput,
    loadHostState,
    setBusyPhase,
    setProgressNote,
    setStaged,
    setUncertainMove,
    staged,
    t,
    targets,
    workspaceChoices
  ])

  const recovery = useBotMoveRecoveryActions({
    bot,
    t,
    recoverySourceHostId,
    recoverySourceBotId,
    canAbortSourceWithoutDest,
    deleteConfirmName,
    onDeleted,
    loadHostState,
    setBusyPhase,
    setStaged,
    setUncertainMove,
    setDismissingChecklist
  })

  return {
    startStage,
    handleWorkspaceResolutionChange,
    handleConfirmMove,
    ...recovery
  }
}
