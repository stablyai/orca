// Recovery, abort/restore, retired source deletion, and checklist dismissal actions for bot moves.
import { useCallback } from 'react'
import { toast } from 'sonner'
import { refreshBotHost } from '@/lib/bot-host-refresh'
import { botHostTarget } from '@/lib/bot-hosts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { Bot } from '../../../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { performBotMoveAbortOrRestore, performBotMoveFinishRecovery } from './bot-move-operations'
import { errorMessage, type MoveTranslateFn } from './bot-move-targets'
import type { StagedMoveState, UncertainMoveState } from './useBotComputerMove'

export function useBotMoveRecoveryActions(args: {
  bot: Bot
  t: MoveTranslateFn
  recoverySourceHostId: ExecutionHostId | null
  recoverySourceBotId: string
  canAbortSourceWithoutDest: boolean
  deleteConfirmName: string
  onDeleted?: () => void
  loadHostState: () => Promise<void>
  setBusyPhase: (phase: string | null) => void
  setStaged: (
    next: StagedMoveState | null | ((curr: StagedMoveState | null) => StagedMoveState | null)
  ) => void
  setUncertainMove: (next: UncertainMoveState | null) => void
  setDismissingChecklist: (loading: boolean) => void
}) {
  const {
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
  } = args

  const handleAbortOrRestore = useCallback(
    async (moveId: string, destHostId: ExecutionHostId | null, transferToken?: string) => {
      if (!recoverySourceHostId) {
        toast.error(
          t('bots.move.sourceHostOffline', 'Source computer is offline; reconnect it to continue.')
        )
        return
      }
      if (destHostId === null && !canAbortSourceWithoutDest) {
        toast.error(
          t(
            'bots.move.destHostOfflineForRestore',
            'Destination computer is offline; reconnect it to verify or roll back any copied bot before restoring.'
          )
        )
        return
      }
      setBusyPhase('aborting')
      try {
        await performBotMoveAbortOrRestore({
          sourceHostId: recoverySourceHostId,
          sourceBotId: recoverySourceBotId,
          moveId,
          destHostId,
          transferToken
        })
        toast.success(t('bots.move.restoredToast', 'Move cancelled; original bot restored'))
        setStaged(null)
        setUncertainMove(null)
        await loadHostState()
      } catch (error) {
        toast.error(errorMessage(error))
      } finally {
        setBusyPhase(null)
      }
    },
    [
      canAbortSourceWithoutDest,
      loadHostState,
      recoverySourceBotId,
      recoverySourceHostId,
      setBusyPhase,
      setStaged,
      setUncertainMove,
      t
    ]
  )

  const handleFinishRecovery = useCallback(
    async (moveId: string, destHostId: ExecutionHostId) => {
      if (!recoverySourceHostId) {
        toast.error(
          t('bots.move.sourceHostOffline', 'Source computer is offline; reconnect it to continue.')
        )
        return
      }
      setBusyPhase('finishing')
      try {
        const result = await performBotMoveFinishRecovery({
          sourceHostId: recoverySourceHostId,
          moveId,
          destHostId
        })
        toast.success(
          t('bots.move.finishedToast', 'Finished moving {{name}}', {
            name: result.receipt.destinationBotName
          })
        )
        setUncertainMove(null)
        await loadHostState()
      } catch (error) {
        toast.error(errorMessage(error))
      } finally {
        setBusyPhase(null)
      }
    },
    [loadHostState, recoverySourceHostId, setBusyPhase, setUncertainMove, t]
  )

  const handleDeleteRetiredOriginal = useCallback(async () => {
    setBusyPhase('deleting-source')
    try {
      await callRuntimeRpc(botHostTarget(bot.hostId), 'bots.move.deleteMovedSource', {
        botId: bot.id,
        confirmBotName: deleteConfirmName.trim()
      })
      toast.success(
        t('bots.move.deletedRetiredToast', 'Removed retired original copy of {{name}}', {
          name: bot.name
        })
      )
      await refreshBotHost(bot.hostId)
      onDeleted?.()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusyPhase(null)
    }
  }, [bot.hostId, bot.id, bot.name, deleteConfirmName, onDeleted, setBusyPhase, t])

  const handleDismissChecklist = useCallback(async () => {
    setDismissingChecklist(true)
    try {
      await callRuntimeRpc(botHostTarget(bot.hostId), 'bots.move.dismissChecklist', {
        botId: bot.id
      })
      await refreshBotHost(bot.hostId)
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setDismissingChecklist(false)
    }
  }, [bot.hostId, bot.id, setDismissingChecklist])

  return {
    handleAbortOrRestore,
    handleFinishRecovery,
    handleDeleteRetiredOriginal,
    handleDismissChecklist
  }
}
