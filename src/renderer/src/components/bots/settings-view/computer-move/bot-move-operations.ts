// Async stage and confirm execution flows extracted from useBotMoveActions.
import { refreshBotHost } from '@/lib/bot-host-refresh'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotMigrationQuiescenceBlocker } from '../../../../../../shared/bots/bot-migration'
import {
  coordinateBotMoveAbortOrRestore,
  coordinateBotMoveConfirm,
  coordinateBotMoveFinishRecovery,
  coordinateBotMoveStage,
  type BotMoveConfirmOutcome
} from '../../../../../../shared/bots/bot-migration-coordinator'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  buildWorkspaceResolutions,
  DETACH_WORKSPACE_VALUE,
  makeMoveEndpoint,
  type CandidateTargetHost,
  type MoveTranslateFn
} from './bot-move-targets'
import type { StagedMoveState } from './useBotComputerMove'

export async function performBotMoveStage(args: {
  bot: Bot
  destTarget: CandidateTargetHost
  stopActiveWork: boolean
  destinationNameInput: string
  allowIdRemap: boolean
  t: MoveTranslateFn
  setProgressNote: (note: string | null) => void
}): Promise<
  | { kind: 'blocked'; blockers: BotMigrationQuiescenceBlocker[] }
  | {
      kind: 'staged'
      staged: StagedMoveState
      initialChoices: Record<string, string>
      verifyError?: string
    }
> {
  const { bot, destTarget, t, setProgressNote } = args
  const destSummary = destTarget.hostSummary!
  const res = await coordinateBotMoveStage({
    source: makeMoveEndpoint(bot.hostId),
    destination: makeMoveEndpoint(destTarget.hostId),
    botId: bot.id,
    destinationInstallationId: destSummary.installationId,
    destinationComputerName: destSummary.computerName,
    stopActiveWork: args.stopActiveWork,
    destinationName: args.destinationNameInput.trim() || bot.name,
    allowIdRemap: args.allowIdRemap,
    onProgress: (ev) => {
      if (ev.phase === 'transferring' && ev.total !== undefined) {
        setProgressNote(
          t('bots.move.progressTransferring', 'Transferring {{done}} of {{total}} chunks…', {
            done: ev.transferred ?? 0,
            total: ev.total
          })
        )
      } else {
        setProgressNote(t('bots.move.progressStage', 'Staging: {{phase}}…', { phase: ev.phase }))
      }
    }
  })

  if (res.kind === 'blocked-active-work') {
    return { kind: 'blocked', blockers: res.blockers }
  }

  const initialChoices: Record<string, string> = {}
  for (const cand of res.stageResult.workspaceCandidates) {
    initialChoices[cand.sourceWorkspaceId] =
      cand.matchedTargets.length === 1 ? cand.matchedTargets[0].workspaceId : DETACH_WORKSPACE_VALUE
  }

  const resolutions = buildWorkspaceResolutions(initialChoices, res.stageResult)
  let verifiedResult = res.stageResult
  let verifyError: string | null = null
  if (resolutions.length > 0) {
    try {
      verifiedResult = await makeMoveEndpoint(destTarget.hostId).verify({
        transferToken: res.transferToken,
        moveId: res.moveId,
        manifestDigest: res.manifestDigest,
        workspaceResolutions: resolutions
      })
    } catch (error) {
      verifyError = error instanceof Error ? error.message : String(error)
    }
  }

  return {
    kind: 'staged',
    initialChoices,
    ...(verifyError ? { verifyError } : {}),
    staged: {
      destHostId: destTarget.hostId,
      moveId: res.moveId,
      manifestDigest: res.manifestDigest,
      transferToken: res.transferToken,
      stageResult: verifiedResult
    }
  }
}

export async function performBotMoveConfirm(args: {
  bot: Bot
  staged: StagedMoveState
  destTarget: CandidateTargetHost
  destinationNameInput: string
  allowIdRemap: boolean
  workspaceChoices: Record<string, string>
  t: MoveTranslateFn
  setProgressNote: (note: string | null) => void
}): Promise<BotMoveConfirmOutcome> {
  const { bot, staged, destTarget, t, setProgressNote } = args
  const destSummary = destTarget.hostSummary!
  const result = await coordinateBotMoveConfirm({
    source: makeMoveEndpoint(bot.hostId),
    destination: makeMoveEndpoint(staged.destHostId),
    moveId: staged.moveId,
    botId: bot.id,
    manifestDigest: staged.manifestDigest,
    transferToken: staged.transferToken,
    destinationInstallationId: destSummary.installationId,
    destinationComputerName: destSummary.computerName,
    destinationName: args.destinationNameInput.trim() || bot.name,
    allowIdRemap: args.allowIdRemap,
    workspaceResolutions: buildWorkspaceResolutions(args.workspaceChoices, staged.stageResult),
    onProgress: (ev) => {
      setProgressNote(
        t('bots.move.progressConfirmPhase', 'Confirming: {{phase}}…', { phase: ev.phase })
      )
    }
  })
  await refreshBotHost(staged.destHostId)
  return result
}

export async function performBotMoveAbortOrRestore(args: {
  sourceHostId: ExecutionHostId
  sourceBotId: string
  moveId: string
  destHostId: ExecutionHostId | null
  transferToken?: string
}): Promise<void> {
  await coordinateBotMoveAbortOrRestore({
    source: makeMoveEndpoint(args.sourceHostId),
    destination: args.destHostId ? makeMoveEndpoint(args.destHostId) : null,
    moveId: args.moveId,
    botId: args.sourceBotId,
    transferToken: args.transferToken
  })
  await Promise.allSettled([
    refreshBotHost(args.sourceHostId),
    ...(args.destHostId ? [refreshBotHost(args.destHostId)] : [])
  ])
}

export async function performBotMoveFinishRecovery(args: {
  sourceHostId: ExecutionHostId
  moveId: string
  destHostId: ExecutionHostId
}): Promise<BotMoveConfirmOutcome> {
  const result = await coordinateBotMoveFinishRecovery({
    source: makeMoveEndpoint(args.sourceHostId),
    destination: makeMoveEndpoint(args.destHostId),
    moveId: args.moveId
  })
  await Promise.allSettled([refreshBotHost(args.sourceHostId), refreshBotHost(args.destHostId)])
  return result
}
