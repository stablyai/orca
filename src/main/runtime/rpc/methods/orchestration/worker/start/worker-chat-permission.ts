import type { RuntimeStore } from '../../../../../construction/runtime-store-contract'
import {
  isAgentFullAccessBlocked,
  isTeamBlockedOptInOwnRecord,
  allowedAgentPermission
} from '#shared/agent-launch/permissions/agent-full-access-policy'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  accessRank,
  isAgentChatPermissionChoice,
  type AgentChatPermissionChoice
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  hasTypedAgentPermission,
  resolveAgentPermission,
  type AgentPermissionSettings
} from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  agentChatPermissionModes,
  savedChatPermissionMode
} from '#shared/agent-launch/permissions/agent-chat-permission-support'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'

export type CoordinatorChatPermission = {
  agent: string
  mode: AgentChatPermissionChoice
  origin?: AgentSessionRecord['permissionModeOrigin']
}

export function snapshotCoordinatorChatPermission(
  caller: OrchestrationEntryCaller | undefined
): CoordinatorChatPermission | undefined {
  const session = sessionCallerOf(caller)
  const host = session && getStructuredAgentSessionHost()
  if (!session || !host) {
    return undefined
  }
  const { sessionId } = session
  const record = host.deps.store.getRecord(sessionId)
  if (!record) {
    return undefined
  }
  if (isTeamBlockedOptInOwnRecord(record)) {
    return { agent: record.provider, mode: 'ask' }
  }
  const support = agentChatPermissionModes(record.provider)
  if (!support) {
    return undefined
  }
  const saved = savedChatPermissionMode(support, record.permissionMode)
  const { adapter } = host.deps
  const launch = host.reads.childLaunchPermissionMode(sessionId)
  const requiresAcquisition = adapter.permissionModeRequiresAcquisition?.(sessionId, saved)
  const running = saved === 'own' ? launch : (adapter.runningPermissionMode?.(sessionId) ?? launch)
  const differs = running !== undefined && running !== saved
  const pending =
    saved === 'own' ? (requiresAcquisition ?? differs) : requiresAcquisition || differs
  return {
    agent: record.provider,
    mode: pending ? 'ask' : saved,
    ...(!pending && record.permissionModeOrigin && { origin: record.permissionModeOrigin })
  }
}

/** The mode a new worker chat starts in, or undefined to start it like a new chat. */
export function workerChatPermissionMode(
  parent: CoordinatorChatPermission | undefined,
  agent: TuiAgent,
  settings: AgentPermissionSettings
): AgentChatPermissionChoice | undefined {
  if (!parent) {
    return undefined
  }
  if (
    parent.mode === 'own' &&
    parent.origin === 'cross-agent-worker-opt-in' &&
    isAgentFullAccessBlocked()
  ) {
    return 'ask'
  }
  const effectiveParentMode = allowedAgentPermission(parent.mode)
  if (parent.agent === agent) {
    return effectiveParentMode
  }
  if (effectiveParentMode === 'own') {
    return undefined
  }
  const workerSetting = resolveAgentPermission(agent, settings)
  // An agent without its own setting shares the chat's mode, even one raised by hand (#49380).
  if (!hasTypedAgentPermission(settings) || workerSetting.source === 'all') {
    return effectiveParentMode
  }
  const support = agentChatPermissionModes(agent)
  // Opt-in: let a non-Ask coordinator honor the worker agent's explicit override.
  if (settings.agentWorkerHonorAgentPermission?.[agent] === true) {
    if (effectiveParentMode === 'ask' || !support) {
      return 'ask'
    }
    if (workerSetting.choice === 'own' && isAgentFullAccessBlocked()) {
      return 'ask'
    }
    return savedChatPermissionMode(support, workerSetting.choice)
  }
  // An agent with its own setting keeps it, never above the chat's mode (#59514).
  if (workerSetting.choice === 'own') {
    // Only under Full access is the agent's own config surely within the chat's mode.
    return effectiveParentMode === 'full-access' ? 'own' : effectiveParentMode
  }
  if (!support) {
    return effectiveParentMode
  }
  // Compare what the agent can run: a mode it lacks asks, so the cap never exceeds the chat's.
  const capped = savedChatPermissionMode(support, workerSetting.choice)
  const chat = savedChatPermissionMode(support, effectiveParentMode)
  return accessRank(capped) < accessRank(chat) ? capped : chat
}

const optInOrigin = 'cross-agent-worker-opt-in' as const

function intersectWorkerModes(
  a: AgentChatPermissionChoice,
  b: AgentChatPermissionChoice
): AgentChatPermissionChoice {
  if (a === b) {
    return a
  }
  if (a === 'own' || b === 'own') {
    return 'ask'
  }
  return accessRank(a) < accessRank(b) ? a : b
}

export function resolveEffectiveWorkerChatPermissionMode(
  parent: CoordinatorChatPermission | undefined,
  agent: TuiAgent,
  live: AgentPermissionSettings,
  committed: AgentPermissionSettings | undefined,
  options: { authorityUncertain?: boolean; settlementTimedOut?: boolean } = {}
): {
  mode: AgentChatPermissionChoice | undefined
  permissionModeOrigin?: AgentSessionRecord['permissionModeOrigin']
  usedOptIn: boolean
} {
  const inherited = (mode: AgentChatPermissionChoice | undefined) => ({
    mode,
    usedOptIn: false,
    ...(parent?.origin && mode !== 'ask' && { permissionModeOrigin: parent.origin })
  })
  if (!parent || parent.agent === agent || parent.mode === 'own') {
    return inherited(workerChatPermissionMode(parent, agent, live))
  }
  const opted = (settings?: AgentPermissionSettings) =>
    settings?.agentWorkerHonorAgentPermission?.[agent] === true
  if (!opted(live) && !opted(committed)) {
    return inherited(workerChatPermissionMode(parent, agent, live))
  }
  if (options.settlementTimedOut) {
    return { mode: 'ask', usedOptIn: false }
  }
  if (!committed || options.authorityUncertain) {
    return inherited(
      workerChatPermissionMode(parent, agent, {
        ...live,
        agentWorkerHonorAgentPermission: undefined
      })
    )
  }
  const support = agentChatPermissionModes(agent)
  const normalized = (settings: AgentPermissionSettings) =>
    support
      ? savedChatPermissionMode(support, workerChatPermissionMode(parent, agent, settings))
      : 'ask'
  const mode = intersectWorkerModes(normalized(live), normalized(committed))
  const usedOptIn =
    !!support &&
    parent.mode !== 'ask' &&
    [live, committed].some(
      (settings) =>
        opted(settings) &&
        hasTypedAgentPermission(settings) &&
        resolveAgentPermission(agent, settings).source === 'agent'
    )
  return usedOptIn ? { mode, usedOptIn, permissionModeOrigin: optInOrigin } : inherited(mode)
}

async function revalidateWorkerPermission(
  records: Pick<
    NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>['deps']['store'],
    'getRecord' | 'replaceSessionOptions'
  >,
  sessionId: string,
  agent: TuiAgent,
  fence: number,
  inheritedMode: AgentChatPermissionChoice | undefined,
  resolve: () => Promise<{ mode: AgentChatPermissionChoice | undefined; settled: boolean }>
) {
  const atRest = (record: AgentSessionRecord) =>
    record.provider === agent &&
    record.lease.runtimeFence === fence &&
    record.lease.claimStatus === 'released' &&
    record.lease.ownerProcess === null
  let expected = inheritedMode
  for (;;) {
    const current = await resolve()
    const record = records.getRecord(sessionId)
    if (!record || !atRest(record)) {
      throw new Error('Worker permission changed during startup')
    }
    // A personal pick, even of the same mode, ends automatic narrowing.
    if (record.permissionModeOrigin !== optInOrigin || record.permissionMode === 'ask') {
      return
    }
    if (!current.settled) {
      throw new Error('Worker permission change was not confirmed')
    }
    // A cross-agent Own parent leaves the initial mode to the new chat's seed.
    if (current.mode === undefined && expected === undefined) {
      return
    }
    const initial = expected ?? record.permissionMode
    if (!isAgentChatPermissionChoice(initial) || record.permissionMode !== initial) {
      throw new Error('Worker permission changed during startup')
    }
    const mode = intersectWorkerModes(initial, current.mode ?? 'ask')
    if (mode === initial) {
      return
    }
    const saved = await records.replaceSessionOptions({
      sessionId,
      fence,
      now: Date.now(),
      permissionMode: mode,
      expectedAtRest: true,
      expectedUpdatedAt: record.updatedAt,
      expectedPermissionMode: initial,
      expectedPermissionModeOrigin: optInOrigin
    })
    if (!atRest(saved)) {
      throw new Error('Worker permission changed during startup')
    }
    if (saved.permissionModeOrigin !== optInOrigin || saved.permissionMode === 'ask') {
      return
    }
    if (saved.permissionMode !== mode) {
      throw new Error('Worker permission change was not confirmed')
    }
    expected = mode
  }
}

export async function workerPermissionForLaunch(
  store: Pick<RuntimeStore, 'workerPermissions'> & { getSettings: () => AgentPermissionSettings },
  parent: CoordinatorChatPermission | undefined,
  agent: TuiAgent
) {
  const state = store.workerPermissions
  const resolve = async () => {
    const settled = state ? await state.gate.waitForAgentPermissionWrites(agent) : true
    const permission = resolveEffectiveWorkerChatPermissionMode(
      parent,
      agent,
      store.getSettings(),
      state?.committed,
      { authorityUncertain: state?.authorityUncertain, settlementTimedOut: !settled }
    )
    return { ...permission, settled }
  }
  const { mode, permissionModeOrigin } = await resolve()
  const revalidate = permissionModeOrigin
    ? (records: Parameters<typeof revalidateWorkerPermission>[0], id: string, fence: number) =>
        revalidateWorkerPermission(records, id, agent, fence, mode, resolve)
    : undefined
  return { mode, permissionModeOrigin, revalidate }
}
