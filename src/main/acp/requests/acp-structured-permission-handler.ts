import { isAgentFullAccessBlocked } from '#shared/agent-launch/permissions/agent-full-access-policy'
import { RequestPermissionResponseSchema } from '../generated/acp-protocol.generated'
import type { AcpPermissionHandler } from '../protocol/acp-permission-requests'
import { acpAnswersRequests } from '../launch/acp-launch-permission-modes'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { acpLatestPermissionPick, acpRunningPermission } from '../options/acp-live-permission-mode'
import * as childState from '../session/children/acp-structured-child'
import {
  hasWindowsCwdShadowingLauncher,
  parseAllowedAntigravityWorkerOrchestrationCommand
} from './acp-antigravity-worker-orchestration-approval'
import { createAcpExternalPermissionReviewGate } from './acp-external-permission-reviewer-gate'
import type { AcpExternalPermissionReviewer } from './acp-external-permission-reviewer-protocol'
import { normalizeReviewerToolLabel } from './acp-external-permission-reviewer-feedback'
import { withExternalPermissionReviewerNote } from './acp-external-permission-reviewer-runner'
import { isAcpEditInsideScratchFolder } from './acp-scratch-edit-approval'
import type { AcpStructuredPrompts } from './acp-structured-prompts'

/** A chat's permission answers: none while nobody can answer, Orca's own in full access (and narrow
 *  agent-mode exceptions: scratch edits in accept-edits, Antigravity worker orchestration commands
 *  in auto, and an optional external tool-free Orca agent reviewer), else the person's. */
export function acpStructuredPermissionHandler(
  session: () => childState.AcpStructuredChild | null,
  _spec: AcpLaunchSpec,
  prompts: AcpStructuredPrompts,
  externalReviewer?: AcpExternalPermissionReviewer
): AcpPermissionHandler {
  const reviewExternal = externalReviewer
    ? createAcpExternalPermissionReviewGate(session, prompts, externalReviewer)
    : null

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
    if (
      fullAccessConfirmed &&
      !isAgentFullAccessBlocked() &&
      acpAnswersRequests(child.spec) &&
      !isDialectRequest()
    ) {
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
    const canAutoApproveAntigravityWorkerOrchestration = (
      current: childState.AcpStructuredChild | null
    ): current is typeof child => {
      if (
        !childState.isAcpReadySession(current) ||
        current.turns?.acceptsRequests !== true ||
        current.spec.agent !== 'antigravity' ||
        current.permission !== 'auto' ||
        acpRunningPermission(current) !== 'auto' ||
        isDialectRequest() ||
        current.spec.dialect.toolCallAgentId?.(request.sessionId, request.toolCall.toolCallId) !==
          undefined
      ) {
        return false
      }
      const latestPick = acpLatestPermissionPick(current)
      return latestPick === undefined || latestPick === 'auto' || latestPick === 'full-access'
    }
    const hasActiveWorkerDispatch = (current: typeof child): boolean => {
      try {
        return current.hasActiveWorkerDispatch?.() === true
      } catch {
        return false
      }
    }
    if (canAutoApproveAntigravityWorkerOrchestration(child)) {
      const allow = request.options.find((option) => option.kind === 'allow_once')
      const parsedCommand = allow
        ? parseAllowedAntigravityWorkerOrchestrationCommand(request, {
            cwd: child.cwd,
            orcaCliCommand: child.orcaCliCommand
          })
        : null
      if (allow && parsedCommand && hasActiveWorkerDispatch(child)) {
        if (parsedCommand.kind === 'ready') {
          return { outcome: { outcome: 'selected', optionId: allow.optionId } }
        }
        const withdrawalGeneration = prompts.withdrawalGeneration
        const shadowed = await hasWindowsCwdShadowingLauncher(
          parsedCommand.directories,
          parsedCommand.stem,
          child.windowsPathext
        )
        const current = session()
        if (
          context.signal.aborted ||
          prompts.withdrawalGeneration !== withdrawalGeneration ||
          current !== child ||
          !childState.isAcpReadySession(current) ||
          !current.turns?.acceptsRequests
        ) {
          return { outcome: { outcome: 'cancelled' } }
        }
        if (
          !shadowed &&
          canAutoApproveAntigravityWorkerOrchestration(current) &&
          hasActiveWorkerDispatch(current)
        ) {
          return { outcome: { outcome: 'selected', optionId: allow.optionId } }
        }
      }
    }
    let escalatedReviewer: {
      decision: 'deny' | 'escalate'
      reviewerAgent: string
      reason: string
    } | null = null
    if (reviewExternal) {
      const reviewed = await reviewExternal({
        expectedChild: child,
        request,
        signal: context.signal,
        isDialectRequest
      })
      if (reviewed?.kind === 'resolved') {
        return reviewed.response
      }
      if (reviewed?.kind === 'escalated') {
        escalatedReviewer = reviewed
      }
    }
    const recordManualAllowIfApproved = (response: { kind: string; optionId?: string }): void => {
      if (response.kind !== 'option' || typeof response.optionId !== 'string') {
        return
      }
      const allowed = request.options.some(
        (option) =>
          option.optionId === response.optionId &&
          (option.kind === 'allow_once' || option.kind === 'allow_always')
      )
      if (!allowed) {
        return
      }
      child.reviewContext?.recordManualApproval(
        normalizeReviewerToolLabel(request.toolCall.title, request.toolCall.name)
      )
    }
    return prompts
      .handle('session/request_permission', request, context, {
        ...(escalatedReviewer
          ? {
              decoratePresentation: (presentation) =>
                withExternalPermissionReviewerNote(
                  presentation,
                  escalatedReviewer.reviewerAgent,
                  escalatedReviewer.reason,
                  escalatedReviewer.decision
                )
            }
          : {}),
        onCommitted: recordManualAllowIfApproved
      })
      .then((reply) => RequestPermissionResponseSchema.parse(reply))
  }
}
