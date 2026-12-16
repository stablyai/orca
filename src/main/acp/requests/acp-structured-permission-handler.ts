import { RequestPermissionResponseSchema } from '../generated/acp-protocol.generated'
import type { AcpPermissionHandler } from '../protocol/acp-permission-requests'
import { acpAnswersRequests } from '../launch/acp-launch-permission-modes'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import {
  acpLatestPermissionPick,
  acpPermissionPickVersion,
  acpRunningPermission
} from '../options/acp-live-permission-mode'
import * as childState from '../session/children/acp-structured-child'
import { isAcpEditInsideScratchFolder } from './acp-scratch-edit-approval'
import type { AcpStructuredPrompts } from './acp-structured-prompts'

/** Only explicitly enabled, bounded reviews may answer before the usual prompt in Ask mode. */
export function acpStructuredPermissionHandler(
  session: () => childState.AcpStructuredChild | null,
  _spec: AcpLaunchSpec,
  prompts: AcpStructuredPrompts
): AcpPermissionHandler {
  return async (request, context) => {
    const child = session()
    if (!childState.isAcpReadySession(child) || !child.turns?.acceptsRequests) {
      // Nobody can answer during Stop, a steer or teardown.
      return { outcome: { outcome: 'cancelled' } }
    }
    const running = acpRunningPermission(child)
    const modeValue = child.options.configOptions.find(
      (option) => option.id === child.options.modeConfigId()
    )?.currentValue
    const fullAccessConfirmed =
      (child.permission === 'full-access' && running === 'full-access') ||
      (child.permission === 'own' &&
        child.launchArgsGrantFullAccess &&
        running === 'own' &&
        modeValue !== undefined &&
        modeValue !== 'plan')
    let dialectChecked: boolean | undefined
    const isDialectRequest = (): boolean =>
      (dialectChecked ??= Boolean(
        child.spec.dialect.request?.('session/request_permission', request)
      ))
    // Do not auto-approve questions or permissions outside a confirmed full-access mode.
    if (fullAccessConfirmed && acpAnswersRequests(child.spec) && !isDialectRequest()) {
      const allow = request.options.find((option) => option.kind === 'allow_once')
      if (allow) {
        return { outcome: { outcome: 'selected', optionId: allow.optionId } }
      }
    }
    const canAutoApproveScratchEdit = (
      current: childState.AcpStructuredChild | null
    ): current is typeof child & { visualsScratchFolder: string } => {
      if (
        !childState.isAcpReadySession(current) ||
        current.turns?.acceptsRequests !== true ||
        current.spec.sharedToolProcess?.deliverVisuals !== true ||
        current.permission !== 'accept-edits' ||
        acpRunningPermission(current) !== 'accept-edits' ||
        typeof current.visualsScratchFolder !== 'string' ||
        isDialectRequest()
      ) {
        return false
      }
      const latestPick = acpLatestPermissionPick(current)
      return (
        latestPick === undefined ||
        latestPick === 'accept-edits' ||
        latestPick === 'auto' ||
        latestPick === 'full-access'
      )
    }
    if (canAutoApproveScratchEdit(child)) {
      const allow = request.options.find((option) => option.kind === 'allow_once')
      if (allow) {
        const withdrawalGeneration = prompts.withdrawalGeneration
        const insideScratch = await isAcpEditInsideScratchFolder(request, {
          scratchFolder: child.visualsScratchFolder,
          cwd: child.cwd
        })
        const current = session()
        // Re-check turn/abort/withdrawal state after filesystem I/O for both approval and prompt fallthrough.
        if (
          context.signal.aborted ||
          prompts.withdrawalGeneration !== withdrawalGeneration ||
          current !== child ||
          !childState.isAcpReadySession(current) ||
          !current.turns?.acceptsRequests
        ) {
          return { outcome: { outcome: 'cancelled' } }
        }
        if (insideScratch && canAutoApproveScratchEdit(current)) {
          return { outcome: { outcome: 'selected', optionId: allow.optionId } }
        }
      }
    }
    if (
      prompts.review &&
      child.spec.agent === 'dsh' &&
      !isDialectRequest() &&
      child.permission === 'ask' &&
      running === 'ask' &&
      !child.launchArgsGrantFullAccess &&
      !child.resumed &&
      !child.historyCatchUp &&
      modeValue !== 'plan'
    ) {
      const turn = child.lane.openTurnId
      const generation = prompts.withdrawalGeneration
      const epoch = child.turns.withdrawalEpoch
      const version = acpPermissionPickVersion(child)
      const live = (): boolean =>
        !context.signal.aborted &&
        session() === child &&
        !child.ended &&
        !child.closeRequested &&
        child.journalClosed === null &&
        !child.connection.closed &&
        !child.connection.exited &&
        child.turns.acceptsRequests &&
        child.turns.running &&
        child.turns.withdrawalEpoch === epoch &&
        prompts.withdrawalGeneration === generation &&
        child.lane.openTurnId === turn &&
        request.sessionId === child.lane.translator.providerSessionId
      const current = (): boolean =>
        live() &&
        !child.resumed &&
        acpPermissionPickVersion(child) === version &&
        child.permission === 'ask' &&
        acpRunningPermission(child) === 'ask' &&
        (acpLatestPermissionPick(child) ?? 'ask') === 'ask' &&
        !child.historyCatchUp &&
        child.options.configOptions.find((opt) => opt.id === child.options.modeConfigId())
          ?.currentValue === modeValue
      if (!live()) {
        return { outcome: { outcome: 'cancelled' } }
      }
      if (turn && current()) {
        const settle = await prompts.review.evaluate(request, turn, context.signal)
        if (!live()) {
          return { outcome: { outcome: 'cancelled' } }
        }
        const optionId = current() ? settle?.() : undefined
        if (optionId && current()) {
          return { outcome: { outcome: 'selected', optionId } }
        }
      }
    }
    return prompts
      .handle('session/request_permission', request, context)
      .then((reply) => RequestPermissionResponseSchema.parse(reply))
  }
}
