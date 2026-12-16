import { RequestPermissionResponseSchema } from '../generated/acp-protocol.generated'
import type { AcpPermissionHandler } from '../protocol/acp-permission-requests'
import { acpAnswersRequests } from '../launch/acp-launch-permission-modes'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { acpLatestPermissionPick, acpRunningPermission } from '../options/acp-live-permission-mode'
import * as childState from '../session/children/acp-structured-child'
import { isAcpEditInsideScratchFolder } from './acp-scratch-edit-approval'
import type { AcpStructuredPrompts } from './acp-structured-prompts'

/** A chat's permission answers: none while nobody can answer, Orca's own in full access (and scratch edits in accept-edits), else the person's. */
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
    const expectsAutoReview =
      running === 'auto' ||
      running === 'accept-edits' ||
      modeValue === 'auto' ||
      modeValue === 'accept-edits' ||
      (running === null &&
        modeValue !== 'plan' &&
        (child.permission === 'auto' || child.permission === 'accept-edits'))
    return prompts
      .handle('session/request_permission', request, context, { expectsAutoReview })
      .then((reply) => RequestPermissionResponseSchema.parse(reply))
  }
}
