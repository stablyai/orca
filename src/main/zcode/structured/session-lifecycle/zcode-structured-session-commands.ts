import { errorMessage } from '#shared/errors/error-message'
import type { AgentSessionThreadGoalChange } from '#shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import type { AgentChildWorkStopAcknowledgement } from '#shared/agent-status/child-work/agent-child-work-stop-targets'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import {
  isZcodeSessionNotFound,
  ZcodeAppServerRequestError,
  ZcodeAppServerUnwrittenError
} from '../../app-server/zcode-app-server-errors'
import type { ZcodeStructuredResolvedLaunch } from '../launch/zcode-structured-launch-resolution'
import { zcodeModeOfPermissionMode } from '../options/zcode-collaboration-modes'
import {
  parseZcodeModelSelection,
  type ZcodeStructuredOptions
} from '../options/zcode-structured-options'
import { zcodeReadOnlyToolAllowlist } from '../prompts/zcode-structured-read-only'
import type { ZcodeStructuredLane } from '../timeline/zcode-structured-lane'
import {
  asJsonRecord as asRecord,
  readNonEmptyString as readString
} from '../../app-server/zcode-json-record'

const OPEN_TIMEOUT_MS = 30_000
const OPTION_TIMEOUT_MS = 15_000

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
  let result: Record<string, unknown>
  try {
    const action =
      change.kind === 'set'
        ? { action: 'set', objective: change.objective }
        : change.kind === 'status'
          ? { action: change.status === 'paused' ? 'pause' : 'resume' }
          : { action: 'clear' }
    result = await connection.request<Record<string, unknown>>(
      'session/goal',
      { sessionId: providerSessionId, ...action },
      { timeoutMs: OPTION_TIMEOUT_MS, signal, abortBeforeWriteOnly: true }
    )
  } catch (error) {
    if (
      error instanceof ZcodeAppServerRequestError ||
      error instanceof ZcodeAppServerUnwrittenError
    ) {
      return { ok: false, rejected: errorMessage(error) }
    }
    throw error
  }
  const snapshot = asRecord(result?.snapshot) ?? result
  const projection = asRecord(snapshot?.projection)
  const goal = asRecord(projection?.target) ?? asRecord(snapshot?.goal)
  if (!goal) {
    if (change.kind !== 'clear' || (projection?.target !== null && snapshot?.goal !== null)) {
      throw new Error('ZCode did not confirm the updated thread goal')
    }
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
    if (change.kind === 'clear') {
      return { ok: false, rejected: 'ZCode did not clear the thread goal' }
    }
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
  signal?: AbortSignal
}): Promise<void> {
  const { connection, providerSessionId, options, launch, pickedPermission, signal } = input
  if (launch.initialInteractionMode === 'plan') {
    const wasPlan = options.modes.isPlan
    const desiredBase =
      pickedPermission && pickedPermission !== 'own'
        ? zcodeModeOfPermissionMode(pickedPermission)
        : undefined
    if (
      desiredBase &&
      desiredBase !== options.modes.currentBaseMode &&
      !options.modes.isLegacyPlan
    ) {
      await options.modes.write(
        connection,
        providerSessionId,
        'permissionMode',
        pickedPermission!,
        OPTION_TIMEOUT_MS,
        signal
      )
    }
    options.modes.seedPlanPermission(pickedPermission === 'own' ? undefined : pickedPermission)
    if (!wasPlan) {
      await options.modes.write(
        connection,
        providerSessionId,
        'interactionMode',
        'plan',
        OPTION_TIMEOUT_MS,
        signal
      )
    }
    return
  }
  if (!pickedPermission || pickedPermission === 'own') {
    return
  }
  const targetMode = zcodeModeOfPermissionMode(pickedPermission)
  if (!targetMode) {
    return
  }
  if (options.modes.isPlan) {
    // Set non-plan target once so leaving Plan issues a single session/setMode to targetMode.
    options.modes.seedPlanPermission(pickedPermission)
    await options.modes.write(
      connection,
      providerSessionId,
      'interactionMode',
      'default',
      OPTION_TIMEOUT_MS,
      signal
    )
    return
  }
  if (targetMode === options.modes.mode) {
    return
  }
  await options.modes.write(
    connection,
    providerSessionId,
    'permissionMode',
    pickedPermission,
    OPTION_TIMEOUT_MS,
    signal
  )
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
    // ZCode persists a draft before entering the v4 input ledger on its first turn.
    persistence: 'deferred',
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
    await options.writeOption(
      connection,
      providerSessionId,
      'model',
      deferredInitialModel,
      OPTION_TIMEOUT_MS,
      signal
    )
  }

  // Apply requested permission mode on resumed sessions (session/resume does not take `mode`),
  // and preserve the chosen non-plan permission when a new session opens in Plan mode.
  if (!newConversation) {
    await applyResumedPermissionMode({
      connection,
      providerSessionId,
      options,
      launch,
      pickedPermission,
      signal
    })
  } else if (launch.initialInteractionMode === 'plan') {
    const desiredBase =
      pickedPermission && pickedPermission !== 'own'
        ? zcodeModeOfPermissionMode(pickedPermission)
        : undefined
    if (
      desiredBase &&
      desiredBase !== options.modes.currentBaseMode &&
      !options.modes.isLegacyPlan
    ) {
      await options.modes.write(
        connection,
        providerSessionId,
        'permissionMode',
        pickedPermission!,
        OPTION_TIMEOUT_MS,
        signal
      )
    }
    options.modes.seedPlanPermission(pickedPermission === 'own' ? undefined : pickedPermission)
  }

  return { snapshot, providerSessionId, newConversation }
}
