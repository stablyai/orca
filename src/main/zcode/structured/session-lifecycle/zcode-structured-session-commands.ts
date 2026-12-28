import { randomUUID } from 'node:crypto'
import { errorMessage } from '#shared/errors/error-message'
import type { AgentSessionThreadGoalChange } from '#shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import type { AgentChildWorkStopAcknowledgement } from '#shared/agent-status/child-work/agent-child-work-stop-targets'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionDispatchOutcome } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionDispatchInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import {
  isZcodeSessionNotFound,
  ZcodeAppServerExitError,
  ZcodeAppServerTimeoutError
} from '../../app-server/zcode-app-server-errors'
import type { ZcodeStructuredResolvedLaunch } from '../launch/zcode-structured-launch-resolution'
import { zcodeModeOfPermissionMode } from '../options/zcode-collaboration-modes'
import {
  parseZcodeModelSelection,
  type ZcodeStructuredOptions
} from '../options/zcode-structured-options'
import { zcodeReadOnlyToolAllowlist } from '../prompts/zcode-structured-read-only'
import type { ZcodeStructuredLane } from '../timeline/zcode-structured-lane'
import { formatZcodeUserMessage } from '../turns/zcode-message-format'
import {
  asJsonRecord as asRecord,
  readNonEmptyString as readString
} from '../../app-server/zcode-json-record'

const OPEN_TIMEOUT_MS = 30_000
const DISPATCH_TIMEOUT_MS = 30_000
const OPTION_TIMEOUT_MS = 15_000

export function rejectedZcodeDispatch(message: string) {
  const fact = agentSessionFailureFact('providerRejected', {
    detail: providerDiagnostic(message, 'person')
  })
  return {
    state: 'rejected' as const,
    ...agentSessionFailureWords(fact, { surface: 'rejection' })
  }
}

function parseGoalStatus(
  raw: string | undefined,
  paused: boolean
): 'active' | 'paused' | 'complete' {
  if (raw === 'active' || raw === 'paused' || raw === 'complete') {
    return raw
  }
  return paused ? 'paused' : 'active'
}

export async function changeZcodeThreadGoal(input: {
  connection: ZcodeAppServerConnection
  providerSessionId: string
  lane: ZcodeStructuredLane
  change: AgentSessionThreadGoalChange
  signal?: AbortSignal
}): Promise<{ ok: true } | { ok: false; rejected: string }> {
  const { connection, providerSessionId, lane, change, signal } = input
  const now = Date.now()
  try {
    const action =
      change.kind === 'set'
        ? { action: 'set', objective: change.objective }
        : change.kind === 'status'
          ? { action: change.status === 'paused' ? 'pause' : 'resume' }
          : { action: 'clear' }
    const result = await connection.request<Record<string, unknown>>(
      'session/goal',
      { sessionId: providerSessionId, ...action },
      { timeoutMs: OPTION_TIMEOUT_MS, signal }
    )
    const goal = asRecord(result?.goal) ?? asRecord(asRecord(result?.projection)?.target)
    if (change.kind === 'clear' || !goal) {
      lane.apply({
        type: 'item.close',
        item: `goal:${now}`,
        join: { thread: providerSessionId },
        body: {
          kind: 'status',
          text: 'Cleared thread goal',
          threadGoal: { state: 'cleared' }
        }
      })
    } else {
      const paused = change.kind === 'status' && change.status === 'paused'
      const resumed = change.kind === 'status' && change.status === 'active'
      lane.apply({
        type: 'item.close',
        item: `goal:${now}`,
        join: { thread: providerSessionId },
        body: {
          kind: 'status',
          text: paused
            ? 'Paused thread goal'
            : resumed
              ? 'Resumed thread goal'
              : `Set thread goal: ${readString(goal.objective) ?? ''}`,
          threadGoal: {
            state: 'set',
            goal: {
              objective:
                readString(goal.objective) ?? (change.kind === 'set' ? change.objective : ''),
              status: parseGoalStatus(readString(goal.status), paused),
              tokenBudget: typeof goal.tokenBudget === 'number' ? goal.tokenBudget : null,
              tokensUsed: typeof goal.tokensUsed === 'number' ? goal.tokensUsed : 0,
              timeUsedSeconds: typeof goal.timeUsedSeconds === 'number' ? goal.timeUsedSeconds : 0,
              createdAt: typeof goal.createdAt === 'number' ? goal.createdAt : now,
              updatedAt: typeof goal.updatedAt === 'number' ? goal.updatedAt : now
            }
          }
        }
      })
    }
    return { ok: true }
  } catch (error) {
    return { ok: false, rejected: errorMessage(error) }
  }
}

export async function stopZcodeBackgroundTasks(input: {
  connection: ZcodeAppServerConnection
  providerSessionId: string
  lane: ZcodeStructuredLane
  taskIds: readonly string[]
  acknowledge?: (acknowledgement: AgentChildWorkStopAcknowledgement) => void
  onCancelled: () => void
}): Promise<{ cancelled: boolean; stillRunning?: true }> {
  const { connection, providerSessionId, lane, taskIds, acknowledge, onCancelled } = input
  let anyCancelled = false
  let anyFailed = false
  for (const id of taskIds) {
    const providerTaskId = lane.subagents.resolveCancelTaskId(id)
    try {
      await connection.request(
        'session/cancelBackgroundTask',
        { sessionId: providerSessionId, taskId: providerTaskId },
        { timeoutMs: 10_000 }
      )
      anyCancelled = true
      acknowledge?.({ taskId: id, outcome: 'cancelled' })
    } catch {
      anyFailed = true
    }
  }
  if (anyCancelled) {
    onCancelled()
  }
  return { cancelled: anyCancelled, ...(anyFailed ? { stillRunning: true as const } : {}) }
}

async function waitForZcodeMcpServersReady(input: {
  connection: ZcodeAppServerConnection
  workspace: { workspaceKey: string; workspacePath: string }
  mcpServers: ZcodeStructuredResolvedLaunch['mcpServers']
  onStartingMcpServers?: (names: readonly string[]) => void
  signal?: AbortSignal
}): Promise<void> {
  const { connection, workspace, mcpServers, onStartingMcpServers, signal } = input
  const deadline = Date.now() + 5_000
  const targetNames = mcpServers.map((s) => s.name)
  while (Date.now() < deadline && !signal?.aborted) {
    const res = await connection
      .request<{ statuses?: Record<string, { status?: string }> }>(
        'mcp/list',
        { workspace, mode: 'status', mcpServers },
        { timeoutMs: 2_000, signal }
      )
      .catch(() => null)
    const statuses = res?.statuses
    if (statuses) {
      const pending = targetNames.filter((name) => {
        const st = statuses[name]?.status
        return !st || st === 'pending' || st === 'connecting'
      })
      onStartingMcpServers?.(pending)
      if (pending.length === 0) {
        break
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

async function applyResumedPermissionMode(input: {
  connection: ZcodeAppServerConnection
  providerSessionId: string
  options: ZcodeStructuredOptions
  launch: ZcodeStructuredResolvedLaunch
  pickedPermission?: AgentChatPermissionChoice
}): Promise<void> {
  const { connection, providerSessionId, options, launch, pickedPermission } = input
  if (!pickedPermission || pickedPermission === 'own') {
    return
  }
  const targetMode =
    launch.initialInteractionMode === 'plan' ? 'plan' : zcodeModeOfPermissionMode(pickedPermission)
  if (!targetMode || targetMode === options.modes.mode) {
    return
  }
  await options.modes
    .write(
      connection,
      providerSessionId,
      launch.initialInteractionMode === 'plan' ? 'interactionMode' : 'permissionMode',
      launch.initialInteractionMode === 'plan' ? 'plan' : pickedPermission,
      OPTION_TIMEOUT_MS
    )
    .catch(() => {})
}

export async function openZcodeProviderSession(input: {
  connection: ZcodeAppServerConnection
  launch: ZcodeStructuredResolvedLaunch
  options: ZcodeStructuredOptions
  fallbackSessionId: string
  pickedPermission?: AgentChatPermissionChoice
  onStartingMcpServers?: (names: readonly string[]) => void
  signal?: AbortSignal
}): Promise<{
  snapshot: Record<string, unknown>
  providerSessionId: string
  newConversation: boolean
}> {
  const { connection, launch, options, pickedPermission, onStartingMcpServers, signal } = input
  const initialMode =
    launch.initialInteractionMode === 'plan'
      ? 'plan'
      : (zcodeModeOfPermissionMode(pickedPermission) ?? 'build')
  const initialModelRef = launch.initialModel ? parseZcodeModelSelection(launch.initialModel) : null
  const initialModelSelection = initialModelRef
    ? launch.initialEffort
      ? { ...initialModelRef, options: { reasoningLevel: launch.initialEffort } }
      : initialModelRef
    : null
  const toolAllowlist = launch.readOnly ? zcodeReadOnlyToolAllowlist(launch.readOnly) : undefined
  const mcpServers = launch.mcpServers.length > 0 ? launch.mcpServers : undefined
  const workspace = { workspaceKey: `local:${launch.cwd}`, workspacePath: launch.cwd }

  if (mcpServers && onStartingMcpServers) {
    onStartingMcpServers(mcpServers.map((s) => s.name))
  }

  let snapshot: Record<string, unknown>
  let newConversation = false
  let deferredInitialModel: string | null = null
  const baseCreatePayload = {
    workspace,
    mode: initialMode,
    ...(launch.initialEffort ? { thoughtLevel: launch.initialEffort } : {}),
    ...(mcpServers ? { mcpServers } : {}),
    ...(toolAllowlist !== undefined ? { toolAllowlist } : {})
  }
  const createSession = async (): Promise<Record<string, unknown>> => {
    try {
      return await connection.request<Record<string, unknown>>(
        'session/create',
        {
          ...baseCreatePayload,
          ...(initialModelSelection ? { model: initialModelSelection } : {})
        },
        { timeoutMs: OPEN_TIMEOUT_MS, signal }
      )
    } catch (error) {
      // Models that declare optionSpecs.reasoningLevel reject a bare {providerId, modelId}; create with the
      // default model first so the snapshot reveals the model's valid reasoning levels, then switch via setModel.
      if (
        initialModelSelection &&
        !launch.initialEffort &&
        error instanceof Error &&
        /reasoning level is required/iu.test(error.message)
      ) {
        deferredInitialModel = launch.initialModel!
        return connection.request<Record<string, unknown>>('session/create', baseCreatePayload, {
          timeoutMs: OPEN_TIMEOUT_MS,
          signal
        })
      }
      throw error
    }
  }

  try {
    if (launch.resumeSessionId) {
      try {
        snapshot = await connection.request<Record<string, unknown>>(
          'session/resume',
          {
            sessionId: launch.resumeSessionId,
            workspace,
            ...(launch.initialEffort ? { thoughtLevel: launch.initialEffort } : {}),
            ...(mcpServers ? { mcpServers } : {}),
            ...(toolAllowlist !== undefined ? { toolAllowlist } : {})
          },
          { timeoutMs: OPEN_TIMEOUT_MS, signal }
        )
      } catch (error) {
        if (!isZcodeSessionNotFound(error)) {
          throw error
        }
        newConversation = true
        snapshot = await createSession()
      }
    } else {
      newConversation = true
      snapshot = await createSession()
    }
    // Wait briefly for session-injected MCP servers (e.g. bot tools) to finish connecting
    // so the very first turn sees their tools instead of racing async stdio handshakes.
    if (mcpServers && mcpServers.length > 0) {
      await waitForZcodeMcpServersReady({
        connection,
        workspace,
        mcpServers,
        onStartingMcpServers,
        signal
      })
    }
  } finally {
    if (mcpServers && onStartingMcpServers) {
      onStartingMcpServers([])
    }
  }

  const sessionInfo = asRecord(snapshot?.session)
  const providerSessionId =
    readString(sessionInfo?.sessionId) ?? launch.resumeSessionId ?? input.fallbackSessionId
  options.adoptSnapshot(snapshot)

  if (deferredInitialModel) {
    await options
      .writeOption(connection, providerSessionId, 'model', deferredInitialModel, OPTION_TIMEOUT_MS)
      .catch(() => {})
  }

  // Apply requested permission mode on resumed sessions (session/resume does not take `mode`).
  if (!newConversation) {
    await applyResumedPermissionMode({
      connection,
      providerSessionId,
      options,
      launch,
      pickedPermission
    })
  }

  return { snapshot, providerSessionId, newConversation }
}

export async function dispatchZcodeTurn(input: {
  connection: ZcodeAppServerConnection
  providerSessionId: string
  workspacePath: string
  options: ZcodeStructuredOptions
  lane: ZcodeStructuredLane
  dispatch: StructuredAgentSessionDispatchInput
}): Promise<AgentSessionDispatchOutcome> {
  const { connection, providerSessionId, workspacePath, options, lane, dispatch } = input
  const execOpts = dispatch.executionOptions
  if (execOpts) {
    dispatch.onInputPreparation?.()
    if (execOpts.model && execOpts.model !== options.activeModel) {
      await options.writeOption(
        connection,
        providerSessionId,
        'model',
        execOpts.model,
        OPTION_TIMEOUT_MS
      )
    }
    if (execOpts.effort) {
      await options.writeOption(
        connection,
        providerSessionId,
        'effort',
        execOpts.effort,
        OPTION_TIMEOUT_MS
      )
    }
    if (execOpts.interactionMode) {
      await options.writeOption(
        connection,
        providerSessionId,
        'interactionMode',
        execOpts.interactionMode,
        OPTION_TIMEOUT_MS
      )
    }
    dispatch.onExecutionSnapshot?.()
  }

  if (dispatch.beforeDispatch) {
    await dispatch.beforeDispatch()
  }
  if (dispatch.isCurrent && !dispatch.isCurrent()) {
    return rejectedZcodeDispatch('Session superseded before dispatch')
  }

  let formatted: Awaited<ReturnType<typeof formatZcodeUserMessage>>
  try {
    formatted = await formatZcodeUserMessage(dispatch.body)
  } catch (error) {
    return rejectedZcodeDispatch(errorMessage(error))
  }
  const { content, attachments } = formatted
  const requestedAt = dispatch.requestedAt ?? Date.now()
  lane.translator.beginSend(dispatch.clientMessageId, content, requestedAt)

  const targetModel = execOpts?.model ?? options.activeModel
  const selection = targetModel ? options.buildModelSelection(targetModel, execOpts?.effort) : null

  try {
    let response: Record<string, unknown>
    // ZCode 4.2+ decouples planEnabled from mode; session/setMode alone cannot toggle planEnabled on an
    // already-open session, whereas v4/command sendText applies both mode and planEnabled atomically.
    if (attachments.length === 0 && options.modes.needsPlanSync) {
      try {
        response = await connection.request<Record<string, unknown>>(
          'v4/command',
          {
            workspace: {
              workspaceKey: `local:${workspacePath}`,
              workspacePath
            },
            commandId: randomUUID(),
            clientId: 'orca',
            sessionId: providerSessionId,
            type: 'sendText',
            issuedAt: Date.now(),
            payload: {
              text: content,
              mode: options.modes.baseMode,
              planEnabled: options.modes.isPlan,
              ...(selection ? { modelSelection: selection } : {})
            }
          },
          { timeoutMs: DISPATCH_TIMEOUT_MS, signal: dispatch.signal }
        )
        options.modes.clearPlanSync()
      } catch (err) {
        // Older ZCode runtimes without v4/command fall back transparently to session/send.
        if (err instanceof Error && /method not found|-32601/iu.test(err.message)) {
          response = await connection.request<Record<string, unknown>>(
            'session/send',
            {
              sessionId: providerSessionId,
              content,
              ...(selection ? { modelSelection: selection } : {})
            },
            { timeoutMs: DISPATCH_TIMEOUT_MS, signal: dispatch.signal }
          )
        } else {
          throw err
        }
      }
    } else {
      response = await connection.request<Record<string, unknown>>(
        'session/send',
        {
          sessionId: providerSessionId,
          content,
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(selection ? { modelSelection: selection } : {})
        },
        { timeoutMs: DISPATCH_TIMEOUT_MS, signal: dispatch.signal }
      )
    }
    const providerMsgId =
      readString(response?.messageId) ??
      readString(response?.inputId) ??
      readString(asRecord(response?.input)?.messageId) ??
      lane.translator.inputMessageIdOf(lane.translator.currentTurnKey)

    if (providerMsgId) {
      return {
        state: 'accepted',
        providerIdentity: {
          provider: 'zcode',
          sessionId: providerSessionId,
          uuid: providerMsgId
        }
      }
    }
    return { state: 'admitted' }
  } catch (error) {
    // A timeout or transport drop after writing does not prove ZCode refused the message.
    if (error instanceof ZcodeAppServerTimeoutError || error instanceof ZcodeAppServerExitError) {
      return { state: 'unknown', reason: errorMessage(error) }
    }
    lane.translator.forgetSend(dispatch.clientMessageId)
    return rejectedZcodeDispatch(errorMessage(error))
  }
}
