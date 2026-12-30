import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { resettleOpenStructuredAgentSessionConversation } from '../host/structured-agent-session-conversation-open'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import {
  filterSupportedSwitchOptions,
  queuedPickApprovalRefusal,
  queuedPickPermissionMode,
  resolveCompatiblePermissionMode
} from './structured-agent-session-provider-handoff'
import {
  commitProviderSwitchOnRecord,
  hostSupportsTargetAgent,
  sessionOwesWorkForProviderSwitch,
  type ProviderSwitchHostContext
} from './structured-agent-session-provider-switch-commit'

/** In-chat switching is enabled globally once released, and always for bot-home sessions. */
export function isProviderSwitchAllowedForRecord(
  deps: Pick<StructuredAgentSessionHostDeps, 'isProviderSwitchReleased' | 'isBotHome'>,
  record: Pick<AgentSessionRecord, 'location'> | null | undefined
): boolean {
  return (
    (deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()) ||
    Boolean(record && deps.isBotHome?.(record.location.workspaceId))
  )
}

export type ChatProviderSwitchOutcome =
  | { ok: true; record: AgentSessionRecord }
  | {
      ok: false
      code: 'not_found' | 'busy' | 'unsupported' | 'refused' | 'account_unavailable'
      message: string
    }

/** Switches an idle chat's provider (and/or model) immediately, committing handoff and divider. */
export async function switchStructuredAgentSessionProvider(
  ctx: ProviderSwitchHostContext & {
    conversation: (sessionId: string) => Promise<StructuredAgentSessionHostSession | null>
    publishStatus: (sessionId: string) => void
  },
  sessionId: string,
  target: {
    provider: StructuredAgentId
    model?: string
    options?: Readonly<Record<string, string>>
    permissionMode?: string
    keepPermissionMode?: boolean
  }
): Promise<ChatProviderSwitchOutcome> {
  if (!ctx.sessions.has(sessionId)) {
    try {
      await ctx.conversation(sessionId)
    } catch {
      return { ok: false, code: 'not_found', message: 'Chat session not found.' }
    }
  }
  return ctx.serialize(sessionId, async (): Promise<ChatProviderSwitchOutcome> => {
    const session = ctx.sessions.get(sessionId)
    if (!session) {
      return { ok: false, code: 'not_found', message: 'Chat session not found.' }
    }
    let record = ctx.deps.store.getRecord(sessionId)
    if (!record) {
      return { ok: false, code: 'not_found', message: 'Chat session not found.' }
    }
    if (!session.child && record.lease.unreconciled && ctx.reconcileLeases) {
      await ctx.reconcileLeases(sessionId)
      await resettleOpenStructuredAgentSessionConversation(ctx.deps, sessionId, session)
      record = ctx.deps.store.getRecord(sessionId)
      if (!record) {
        return { ok: false, code: 'not_found', message: 'Chat session not found.' }
      }
    }
    if (await sessionOwesWorkForProviderSwitch(ctx, sessionId, session)) {
      return {
        ok: false,
        code: 'busy',
        message: 'Wait for the current turn to finish before switching agents.'
      }
    }
    if (target.provider === record.provider) {
      if (
        target.model === undefined &&
        target.options === undefined &&
        target.permissionMode === undefined
      ) {
        return { ok: true, record }
      }
      const modelChanged = target.model !== undefined && target.model !== record.options?.model
      const { effort: previousEffort, ...restOptions } = record.options ?? {}
      const carriedOptions =
        modelChanged && target.options?.effort === undefined
          ? restOptions
          : { ...restOptions, ...(previousEffort !== undefined ? { effort: previousEffort } : {}) }
      const mergedRaw = {
        ...carriedOptions,
        ...target.options,
        ...(target.model !== undefined ? { model: target.model } : {})
      }
      const nextOptions = filterSupportedSwitchOptions(ctx.deps.agents, target.provider, mergedRaw)
      const nextPermissionMode =
        target.permissionMode !== undefined
          ? resolveCompatiblePermissionMode(
              target.provider,
              target.permissionMode,
              record.permissionMode
            )
          : undefined
      const updated = await ctx.deps.store.replaceSessionOptions({
        sessionId,
        fence: record.lease.runtimeFence,
        options: nextOptions ?? {},
        ...(nextPermissionMode !== undefined ? { permissionMode: nextPermissionMode } : {}),
        now: ctx.now()
      })
      if (target.model !== undefined) {
        ctx.deps.adapter.noteModelPick?.({ sessionId, fence: record.lease.runtimeFence })
      }
      const cleared = await dropStagedPickAfterDirectSwitch(ctx, sessionId)
      ctx.publishWorkChanged(sessionId)
      ctx.publishStatus(sessionId)
      return { ok: true, record: cleared ?? updated }
    }
    const approvalRefusal = queuedPickApprovalRefusal(target.provider, record)
    if (approvalRefusal) {
      return { ok: false, code: 'refused', message: approvalRefusal }
    }
    if (!hostSupportsTargetAgent(ctx.deps, record, target.provider)) {
      return {
        ok: false,
        code: 'unsupported',
        message: `Host does not support ${target.provider}.`
      }
    }
    const permissionMode = resolveCompatiblePermissionMode(
      target.provider,
      target.keepPermissionMode ? record.permissionMode : target.permissionMode,
      record.permissionMode
    )
    const resolveHome = ctx.deps.resolveSwitchAccountHome
    if (!resolveHome) {
      return {
        ok: false,
        code: 'account_unavailable',
        message: `Could not resolve an account for ${target.provider}.`
      }
    }
    let accountHome: AgentSessionAccountHome
    try {
      accountHome = await resolveHome(target.provider, record, permissionMode)
    } catch {
      return {
        ok: false,
        code: 'account_unavailable',
        message: `Could not resolve an account for ${target.provider}.`
      }
    }
    if (session.child) {
      await ctx.stopAgent(sessionId, { cause: 'evict', resting: true })
    }
    const latest = ctx.deps.store.getRecord(sessionId)
    if (
      !latest ||
      latest.rewind?.phase === 'prepared' ||
      latest.rewind?.phase === 'provider-succeeded' ||
      session.child !== null ||
      latest.lease.ownerProcess !== null ||
      latest.lease.claimStatus !== 'released' ||
      (await sessionOwesWorkForProviderSwitch(ctx, sessionId, session))
    ) {
      return {
        ok: false,
        code: 'busy',
        message: 'Wait for the current turn to finish before switching agents.'
      }
    }
    const rawOptions = {
      ...target.options,
      ...(target.model !== undefined ? { model: target.model } : {})
    }
    const filteredOptions = filterSupportedSwitchOptions(
      ctx.deps.agents,
      target.provider,
      Object.keys(rawOptions).length > 0 ? rawOptions : undefined
    )
    // The store checks the mode again right before the write, from the same pick.
    const pickedPermissionMode = target.keepPermissionMode
      ? latest.permissionMode
      : target.permissionMode
    const updated = await commitProviderSwitchOnRecord(ctx, sessionId, session, latest, {
      provider: target.provider,
      accountHome,
      options: filteredOptions,
      permissionMode: queuedPickPermissionMode(
        target.provider,
        pickedPermissionMode,
        latest,
        ctx.deps.configuredPermissionMode
      ),
      pickedPermissionMode
    })
    if (!updated) {
      return {
        ok: false,
        code: 'busy',
        message: 'The chat changed while switching agents. Try again.'
      }
    }
    const cleared = await dropStagedPickAfterDirectSwitch(ctx, sessionId)
    if (cleared) {
      ctx.publishWorkChanged(sessionId)
    }
    ctx.publishStatus(sessionId)
    return { ok: true, record: cleared ?? updated }
  })
}

// Why: a direct switch is the chat's newest agent choice; an older staged pick would otherwise
// move the chat back on its next non-composer wake.
async function dropStagedPickAfterDirectSwitch(
  ctx: Pick<ProviderSwitchHostContext, 'deps' | 'now'>,
  sessionId: string
): Promise<AgentSessionRecord | null> {
  if (!ctx.deps.store.getRecord(sessionId)?.stagedTargetSelection) {
    return null
  }
  return ctx.deps.store.updateRecord(sessionId, {
    kind: 'staged-target-selection',
    targetSelection: null,
    now: ctx.now()
  })
}
