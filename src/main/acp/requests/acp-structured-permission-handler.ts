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
import {
  ANTIGRAVITY_AUTO_SESSION_ALLOW_OPTION_ID,
  antigravityAutoSessionAllowKey,
  withAntigravityAutoSessionAllowOption
} from './acp-antigravity-auto-session-approval'
import {
  hasWindowsCwdShadowingLauncher,
  parseAllowedAntigravityWorkerOrchestrationCommand
} from './acp-antigravity-worker-orchestration-approval'
import { isAcpEditInsideScratchFolder } from './acp-scratch-edit-approval'
import type { AcpStructuredPrompts } from './acp-structured-prompts'

/** A chat's permission answers: none while nobody can answer, Orca's own in full access (and narrow
 *  agent-mode exceptions: scratch edits in accept-edits, Antigravity worker orchestration commands
 *  and user-confirmed session approvals in auto), else the person's. */
export function acpStructuredPermissionHandler(
  session: () => childState.AcpStructuredChild | null,
  _spec: AcpLaunchSpec,
  prompts: AcpStructuredPrompts
): AcpPermissionHandler {
  let antigravityAutoSessionAllow: {
    child: childState.AcpStructuredChild
    pickVersion: number
    keys: Set<string>
  } | null = null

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
    const isConfirmedAntigravityAutoMode = (
      current: childState.AcpStructuredChild | null
    ): current is typeof child => {
      if (
        !childState.isAcpReadySession(current) ||
        current.turns?.acceptsRequests !== true ||
        current.spec.agent !== 'antigravity' ||
        current.permission !== 'auto' ||
        acpRunningPermission(current) !== 'auto'
      ) {
        return false
      }
      const latestPick = acpLatestPermissionPick(current)
      return latestPick === undefined || latestPick === 'auto' || latestPick === 'full-access'
    }
    if (!isConfirmedAntigravityAutoMode(child)) {
      antigravityAutoSessionAllow = null
    }
    const canAutoApproveAntigravityAuto = (
      current: childState.AcpStructuredChild | null
    ): current is typeof child =>
      isConfirmedAntigravityAutoMode(current) &&
      !isDialectRequest() &&
      current.spec.dialect.toolCallAgentId?.(request.sessionId, request.toolCall.toolCallId) ===
        undefined
    const hasActiveWorkerDispatch = (current: typeof child): boolean => {
      try {
        return current.hasActiveWorkerDispatch?.() === true
      } catch {
        return false
      }
    }
    if (canAutoApproveAntigravityAuto(child)) {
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
          canAutoApproveAntigravityAuto(current) &&
          hasActiveWorkerDispatch(current)
        ) {
          return { outcome: { outcome: 'selected', optionId: allow.optionId } }
        }
      }
      const activeChild = session()
      if (activeChild === child && canAutoApproveAntigravityAuto(activeChild)) {
        const sessionKey = allow
          ? antigravityAutoSessionAllowKey(request, { cwd: activeChild.cwd })
          : null
        if (allow && sessionKey !== null) {
          const pickVersion = acpPermissionPickVersion(activeChild)
          if (
            antigravityAutoSessionAllow?.child === activeChild &&
            antigravityAutoSessionAllow.pickVersion === pickVersion &&
            antigravityAutoSessionAllow.keys.has(sessionKey)
          ) {
            return { outcome: { outcome: 'selected', optionId: allow.optionId } }
          }
          return prompts
            .handle('session/request_permission', request, context, {
              decoratePresentation: (presentation) =>
                withAntigravityAutoSessionAllowOption(presentation, allow.optionId),
              onCommitted: (response) => {
                if (
                  response.kind !== 'option' ||
                  response.optionId !== ANTIGRAVITY_AUTO_SESSION_ALLOW_OPTION_ID
                ) {
                  return
                }
                const current = session()
                if (current !== activeChild || !isConfirmedAntigravityAutoMode(current)) {
                  return
                }
                const committedVersion = acpPermissionPickVersion(current)
                if (committedVersion !== pickVersion) {
                  return
                }
                if (
                  antigravityAutoSessionAllow?.child !== current ||
                  antigravityAutoSessionAllow.pickVersion !== committedVersion
                ) {
                  antigravityAutoSessionAllow = {
                    child: current,
                    pickVersion: committedVersion,
                    keys: new Set()
                  }
                }
                antigravityAutoSessionAllow.keys.add(sessionKey)
              }
            })
            .then((reply) => RequestPermissionResponseSchema.parse(reply))
        }
      }
    }
    return prompts
      .handle('session/request_permission', request, context)
      .then((reply) => RequestPermissionResponseSchema.parse(reply))
  }
}
