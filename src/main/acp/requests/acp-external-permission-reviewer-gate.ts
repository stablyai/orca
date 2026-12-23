import type {
  RequestPermissionRequest,
  RequestPermissionResponse
} from '../generated/acp-protocol.generated'
import { isDegradedAcpPermissionRequest } from '../protocol/acp-permission-requests'
import {
  acpLatestPermissionPick,
  acpPermissionPickVersion,
  acpRunningPermission
} from '../options/acp-live-permission-mode'
import * as childState from '../session/children/acp-structured-child'
import * as workerApproval from './acp-antigravity-worker-orchestration-approval'
import {
  BYPASS_SANDBOX_KEYS,
  hasSecurityWarningMetadata,
  isExternalPermissionReviewEligible,
  isRecord,
  readConsistentBooleanField,
  serializeExactInput,
  type AcpExternalPermissionReviewer
} from './acp-external-permission-reviewer-protocol'
import type { AcpStructuredPrompts } from './acp-structured-prompts'

const MCP_SERVER_KEYS = ['ServerName', 'server_name', 'serverName'] as const
const MCP_TOOL_KEYS = ['ToolName', 'tool_name', 'toolName'] as const

/** Exact cache key for reviewer-approved `forSession` decisions; binds full arguments and fails closed. */
export function externalPermissionReviewCacheKey(
  request: RequestPermissionRequest,
  cwd: string
): string | null {
  if (isDegradedAcpPermissionRequest(request) || hasSecurityWarningMetadata(request)) {
    return null
  }
  const { toolCall } = request
  if (toolCall.kind === 'execute') {
    if (!isRecord(toolCall.rawInput)) {
      return null
    }
    const serializedInput = serializeExactInput(toolCall.rawInput)
    const command = workerApproval.readConsistentStringField(
      toolCall.rawInput,
      workerApproval.COMMAND_INPUT_KEYS,
      true
    )
    const rawCwd = workerApproval.readConsistentStringField(
      toolCall.rawInput,
      workerApproval.CWD_INPUT_KEYS,
      false
    )
    const bypassSandbox = readConsistentBooleanField(toolCall.rawInput, BYPASS_SANDBOX_KEYS)
    const effectiveCwd = rawCwd && rawCwd.trim().length > 0 ? rawCwd : cwd.trim()
    if (
      serializedInput === null ||
      !command ||
      rawCwd === null ||
      bypassSandbox === null ||
      !effectiveCwd
    ) {
      return null
    }
    return JSON.stringify([
      'execute',
      command,
      effectiveCwd,
      bypassSandbox ?? false,
      serializedInput
    ])
  }
  const kind = toolCall.kind ?? ''
  const name = typeof toolCall.name === 'string' ? toolCall.name.trim() : ''
  const title = typeof toolCall.title === 'string' ? toolCall.title.trim() : ''
  if (!name && !title) {
    return null
  }
  const serializedInput = serializeExactInput(toolCall.rawInput)
  if (serializedInput === null) {
    return null
  }
  let serverName = ''
  let toolName = ''
  if (isRecord(toolCall.rawInput)) {
    const parsedServer = workerApproval.readConsistentStringField(
      toolCall.rawInput,
      MCP_SERVER_KEYS,
      false
    )
    const parsedTool = workerApproval.readConsistentStringField(
      toolCall.rawInput,
      MCP_TOOL_KEYS,
      false
    )
    if (parsedServer === null || parsedTool === null) {
      return null
    }
    serverName = parsedServer ?? ''
    toolName = parsedTool ?? ''
  }
  if (serverName && toolName) {
    return JSON.stringify(['mcp', kind, serverName, toolName, serializedInput])
  }
  if (name === 'call_mcp_tool') {
    return null
  }
  return JSON.stringify(['tool', kind, name, title, serverName, toolName, serializedInput])
}

function isAcpPlanMode(
  child: Pick<childState.AcpStructuredChild, 'spec'>,
  modeValue: string | undefined
): boolean {
  if (!modeValue) {
    return false
  }
  const dialectPlanId = child.spec.dialect.interactionModes?.plan
  return modeValue === 'plan' || (dialectPlanId !== undefined && modeValue === dialectPlanId)
}

function readModeValue(child: childState.AcpStructuredChild): string | undefined {
  const value = child.options.configOptions.find(
    (option) => option.id === child.options.modeConfigId()
  )?.currentValue
  return typeof value === 'string' ? value : undefined
}

function resetGateState(
  child: childState.AcpStructuredChild,
  modeSignature: string,
  pickVersion: number,
  settingsSignature: string
) {
  return {
    child,
    modeSignature,
    pickVersion,
    settingsSignature,
    approvedKeys: new Set<string>(),
    consecutiveDenials: 0
  }
}

export type ExternalPermissionReviewGateOutcome =
  | { kind: 'resolved'; response: RequestPermissionResponse }
  | { kind: 'escalated'; reviewerAgent: string; reason: string }
  | null

/** Stateful session-scoped evaluator for delegating eligible ACP permission prompts to an external reviewer. */
export function createAcpExternalPermissionReviewGate(
  session: () => childState.AcpStructuredChild | null,
  prompts: AcpStructuredPrompts,
  externalReviewer: AcpExternalPermissionReviewer
) {
  let state: ReturnType<typeof resetGateState> | null = null

  return async (input: {
    expectedChild: childState.AcpStructuredChild
    request: RequestPermissionRequest
    signal: AbortSignal
    isDialectRequest: () => boolean
  }): Promise<ExternalPermissionReviewGateOutcome> => {
    const activeChild = session()
    const activeModeValue = activeChild ? readModeValue(activeChild) : undefined
    const activeInPlanMode = activeChild ? isAcpPlanMode(activeChild, activeModeValue) : false
    if (activeInPlanMode) {
      state = null
      return null
    }
    if (
      activeChild !== input.expectedChild ||
      !childState.isAcpReadySession(activeChild) ||
      activeChild.turns?.acceptsRequests !== true
    ) {
      return null
    }
    const activeRunning = acpRunningPermission(activeChild)
    const modeSignature = `${activeChild.permission}:${activeRunning ?? ''}:${activeModeValue ?? ''}`
    const pickVersion = acpPermissionPickVersion(activeChild)
    const isSubagent =
      activeChild.spec.dialect.toolCallAgentId?.(
        input.request.sessionId,
        input.request.toolCall.toolCallId
      ) !== undefined
    const initialSettings = externalReviewer.readSettings()
    const initialSignature = JSON.stringify(initialSettings ?? null)
    if (
      state?.child !== activeChild ||
      state.modeSignature !== modeSignature ||
      state.pickVersion !== pickVersion ||
      state.settingsSignature !== initialSignature
    ) {
      state = resetGateState(activeChild, modeSignature, pickVersion, initialSignature)
    }
    const reviewerSettings = isExternalPermissionReviewEligible({
      settings: initialSettings,
      agent: activeChild.spec.agent,
      permission: activeChild.permission,
      runningPermission: activeRunning,
      latestPick: acpLatestPermissionPick(activeChild),
      inPlanMode: activeInPlanMode,
      request: input.request,
      isDialectRequest: input.isDialectRequest(),
      isSubagent,
      consecutiveDenials: state.consecutiveDenials
    })
    if (!reviewerSettings) {
      if (!initialSettings?.enabled) {
        state = null
      }
      return null
    }
    const settingsSignature = JSON.stringify(reviewerSettings)
    if (state.settingsSignature !== settingsSignature) {
      state = resetGateState(activeChild, modeSignature, pickVersion, settingsSignature)
    }
    const allow = input.request.options.find((option) => option.kind === 'allow_once')
    const reject = input.request.options.find((option) => option.kind === 'reject_once')
    if (!allow) {
      return null
    }
    const cacheKey = externalPermissionReviewCacheKey(input.request, activeChild.cwd)
    if (cacheKey !== null && state.approvedKeys.has(cacheKey)) {
      return {
        kind: 'resolved',
        response: { outcome: { outcome: 'selected', optionId: allow.optionId } }
      }
    }
    const reviewState = state
    const withdrawalGeneration = prompts.withdrawalGeneration
    const review = await externalReviewer
      .review({
        agent: activeChild.spec.agent,
        cwd: activeChild.cwd,
        request: input.request,
        settings: reviewerSettings,
        signal: input.signal
      })
      .catch(() => ({
        decision: 'escalate' as const,
        reason: 'External permission reviewer failed.'
      }))
    const current = session()
    if (
      input.signal.aborted ||
      prompts.withdrawalGeneration !== withdrawalGeneration ||
      current !== activeChild ||
      !childState.isAcpReadySession(current) ||
      !current.turns?.acceptsRequests
    ) {
      return { kind: 'resolved', response: { outcome: { outcome: 'cancelled' } } }
    }
    const currentModeValue = readModeValue(current)
    const currentRunning = acpRunningPermission(current)
    const currentSignature = `${current.permission}:${currentRunning ?? ''}:${currentModeValue ?? ''}`
    const currentVersion = acpPermissionPickVersion(current)
    const stateUnchanged =
      currentSignature === modeSignature &&
      currentVersion === pickVersion &&
      state?.child === current &&
      state.modeSignature === currentSignature &&
      state.pickVersion === currentVersion &&
      state.settingsSignature === settingsSignature
    const afterSettings = isExternalPermissionReviewEligible({
      settings: externalReviewer.readSettings(),
      agent: current.spec.agent,
      permission: current.permission,
      runningPermission: currentRunning,
      latestPick: acpLatestPermissionPick(current),
      inPlanMode: isAcpPlanMode(current, currentModeValue),
      request: input.request,
      isDialectRequest: input.isDialectRequest(),
      isSubagent,
      consecutiveDenials: state?.consecutiveDenials ?? 0
    })
    if (
      afterSettings === null ||
      JSON.stringify(afterSettings) !== settingsSignature ||
      !stateUnchanged
    ) {
      // Only reset when the review's own state is still current and mode/pick/settings changed.
      if (
        state === reviewState &&
        (!stateUnchanged || externalReviewer.readSettings()?.enabled !== true)
      ) {
        state = null
      }
      return null
    }
    if (review.decision === 'approve') {
      state.consecutiveDenials = 0
      if (review.forSession === true && cacheKey !== null) {
        state.approvedKeys.add(cacheKey)
      }
      return {
        kind: 'resolved',
        response: { outcome: { outcome: 'selected', optionId: allow.optionId } }
      }
    }
    if (review.decision === 'deny' && reject) {
      state.consecutiveDenials += 1
      return {
        kind: 'resolved',
        response: { outcome: { outcome: 'selected', optionId: reject.optionId } }
      }
    }
    return { kind: 'escalated', reviewerAgent: reviewerSettings.agentId, reason: review.reason }
  }
}
