// Automatic fallback across a bot's configured `fallbackAgents` list when a chat hits a usage limit.
import type { BotAgent, BotFallbackEntryInput } from '../../shared/bot-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../shared/agent-session/journal/agent-session-turn-notice'
import { usageLimitContinueMutation } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue-message'
import type { HostUsageLimitCut } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionMutationContext } from '../native-chat/agent-session-wire/operations/structured-agent-session-mutation-context'
import { hostSupportsTargetAgent } from '../native-chat/agent-session-wire/operations/structured-agent-session-provider-switch-commit'
import type { StructuredAgentSessionClientDelivery } from '../native-chat/agent-session-wire/publication/subscribers/structured-agent-session-client-delivery'
import type { UsageLimitContinueDeps } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue-deps'
import { writeStructuredAgentSessionOrcaNote } from '../native-chat/agent-session-wire/structured-agent-session-orca-note'
import {
  isUsageLimitChatOpen,
  cutPredatesProviderSwitch,
  isUsageLimitCutBlocked
} from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-disposition'
import type { UsageLimitAccountHolds } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-cold-cuts'
import type { UsageLimitProviderTracker } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-providers'
import { BotUsageLimitFallbackCoordinator } from './bot-usage-limit-fallback-state'

export {
  BotUsageLimitFallbackCoordinator,
  formatAllFallbacksExhaustedNotice,
  formatFallbackResetTime,
  type FallbackPick
} from './bot-usage-limit-fallback-state'

export type BotUsageLimitFallbackDeps = {
  coordinator: BotUsageLimitFallbackCoordinator
  botByHome: (
    workspaceId: string
  ) =>
    | { id: string; name: string; fallbackAgents?: readonly BotFallbackEntryInput[] }
    | null
    | undefined
  store: UsageLimitContinueDeps['host']['store'] & {
    getRecord: (id: string) => AgentSessionRecord | null
  }
  supportsAgent: (record: AgentSessionRecord, agent: BotAgent) => boolean
  switchChatProvider: StructuredAgentSessionHost['mutations']['switchChatProvider']
  send: UsageLimitContinueDeps['send']
  hostForNote: Pick<StructuredAgentSessionHost, 'deps' | 'conversation'>
  publish: (sessionId: string) => void
  logger: UsageLimitContinueDeps['host']['logger']
  now: () => number
}

export type BotUsageLimitFallbackRunner = {
  run: (input: {
    sessionId: string
    cut: HostUsageLimitCut
    blockedProviders: ReadonlySet<string>
    blockedResets?: ReadonlyMap<string, number>
  }) => Promise<boolean>
  retain: (openSessionIds: ReadonlySet<string>) => void
  clear: () => void
}

/** Builds the sweep runner for automatic fallback across a bot's `fallbackAgents`. */
export function createBotUsageLimitFallbackRunner(
  context: StructuredAgentSessionMutationContext,
  host: Pick<StructuredAgentSessionHost, 'send' | 'deps' | 'conversation'> & {
    mutations: Pick<StructuredAgentSessionHost['mutations'], 'switchChatProvider'>
  },
  delivery: Pick<StructuredAgentSessionClientDelivery, 'publishStatus'>
): BotUsageLimitFallbackRunner {
  const coordinator = new BotUsageLimitFallbackCoordinator()
  return {
    run: (input) =>
      context.deps.botByHome
        ? handleBotUsageLimitFallback(
            {
              coordinator,
              botByHome: context.deps.botByHome,
              store: context.deps.store,
              supportsAgent: (record, agent) =>
                hostSupportsTargetAgent(context.deps, record, agent),
              switchChatProvider: host.mutations.switchChatProvider,
              send: (params) =>
                host.send({ callerKey: 'trusted-local:usage-limit-continue' }, params),
              hostForNote: host,
              publish: delivery.publishStatus,
              logger: context.deps.logger,
              now: context.now
            },
            input
          )
        : Promise.resolve(false),
    retain: (openSessionIds) => coordinator.retain(openSessionIds),
    clear: () => coordinator.clear()
  }
}

/** Attempts fallback switches for currently blocked candidate sessions during a sweep pass. */
export async function runBotFallbackSweepPass(
  runner: BotUsageLimitFallbackRunner | undefined,
  candidateIds: readonly string[],
  limitedProviders: Pick<UsageLimitProviderTracker, 'providers' | 'resets'>,
  cold: Pick<UsageLimitColdCuts, 'readForSweep'>,
  holds: Pick<UsageLimitAccountHolds, 'withSwitchReset' | 'verdict'>,
  now: () => number,
  options: {
    /** Re-reads account attribution: an automatic account switch may have freed the chat. */
    refreshAttribution?: (sessionId: string, cut: HostUsageLimitCut) => Promise<void>
    /** Whether the continuation controls still allow Orca to continue this cut. */
    isContinuable?: (sessionId: string, cut: HostUsageLimitCut) => boolean
    /** Most fallback switches this pass may start; each one sends a continue. */
    maxSwitches?: number
  } = {}
): Promise<ReadonlySet<string>> {
  const switched = new Set<string>()
  if (!runner || candidateIds.length === 0) {
    return switched
  }
  const providers = limitedProviders.providers()
  const resets = limitedProviders.resets()
  for (const sessionId of candidateIds) {
    if (switched.size >= (options.maxSwitches ?? Number.POSITIVE_INFINITY)) {
      break
    }
    const read = await cold.readForSweep(sessionId)
    if (read === 'unreadable' || !read) {
      continue
    }
    await options.refreshAttribution?.(sessionId, read)
    if (
      !isUsageLimitCutBlocked(holds, sessionId, read, now()) ||
      options.isContinuable?.(sessionId, read) === false
    ) {
      continue
    }
    if (
      await runner.run({
        sessionId,
        cut: read,
        blockedProviders: providers,
        blockedResets: resets
      })
    ) {
      switched.add(sessionId)
    }
  }
  return switched
}

/** Handles a bot chat's usage-limit cut by switching to the next available fallback agent or notifying once. */
export async function handleBotUsageLimitFallback(
  deps: BotUsageLimitFallbackDeps,
  input: {
    sessionId: string
    cut: HostUsageLimitCut
    blockedProviders: ReadonlySet<string>
    blockedResets?: ReadonlyMap<string, number>
  }
): Promise<boolean> {
  const { sessionId, cut, blockedProviders, blockedResets } = input
  const record = deps.store.getRecord(sessionId)
  if (
    !record ||
    record.location.executionHostId !== deps.store.hostId ||
    record.location.wslDistro !== null ||
    !isUsageLimitChatOpen(deps.store, sessionId) ||
    // A manual switch committed after the cut was read: the new provider never hit this limit.
    cutPredatesProviderSwitch(record, cut)
  ) {
    return false
  }
  const bot = deps.botByHome(record.location.workspaceId)
  if (!bot?.fallbackAgents?.length) {
    return false
  }
  const now = deps.now()
  if (deps.coordinator.alreadySwitchedForCut(sessionId, cut.turnItemId)) {
    // The switch committed earlier; only a continue that was refused is retried, on that agent.
    const pending = deps.coordinator.pendingContinuation(sessionId, cut.turnItemId)
    if (!pending || record.provider !== pending.agent) {
      deps.coordinator.clearContinuationPending(sessionId)
      return false
    }
    return continueAfterSwitch(deps, record, cut, now)
  }
  deps.coordinator.recordExhausted(sessionId, record.provider, cut.resetsAt, now)

  const attempted = new Set<string>([record.provider])
  while (true) {
    const live = deps.store.getRecord(sessionId)
    if (!live) {
      return false
    }
    const pick = deps.coordinator.pickNextFallback({
      sessionId,
      currentAgent: live.provider,
      fallbackAgents: bot.fallbackAgents,
      blockedProviders: new Set([...blockedProviders, ...attempted]),
      ...(blockedResets ? { blockedResets } : {}),
      supportsAgent: (agent) => deps.supportsAgent(live, agent),
      now
    })
    if (pick.kind === 'none') {
      return false
    }
    if (pick.kind === 'exhausted') {
      const text = deps.coordinator.claimExhaustedNotification(
        sessionId,
        cut.turnItemId,
        pick.exhaustedAgents,
        pick.earliestResetsAt
      )
      if (text) {
        await writeStructuredAgentSessionOrcaNote(
          deps.hostForNote,
          sessionId,
          `bot-fallback-exhausted:${cut.turnItemId}`,
          {
            kind: 'status',
            text,
            tone: 'notice',
            presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
          }
        ).catch((error: unknown) => {
          // A claim kept after a failed write would silence this notice for every later pass.
          deps.coordinator.releaseExhaustedNotification(
            sessionId,
            cut.turnItemId,
            pick.exhaustedAgents,
            pick.earliestResetsAt
          )
          deps.logger.warn('writing bot fallback exhausted notice failed', {
            scope: 'bot-usage-limit-fallback',
            sessionId,
            error
          })
        })
        deps.publish(sessionId)
      }
      return false
    }
    let committed: AgentSessionRecord | null = null
    try {
      const switched = await deps.switchChatProvider(sessionId, {
        provider: pick.agent,
        ...(pick.model ? { model: pick.model } : {}),
        ...(pick.effort ? { options: { effort: pick.effort } } : {}),
        keepPermissionMode: true
      })
      // A busy or vanished chat says nothing about the agent: retry on a later pass.
      if (!switched.ok && (switched.code === 'busy' || switched.code === 'not_found')) {
        return false
      }
      committed = switched.ok ? switched.record : null
    } catch (error) {
      // The record is updated before the divider is written, so a rejection can follow a commit.
      const after = deps.store.getRecord(sessionId)
      deps.logger.warn('bot fallback switch rejected', {
        scope: 'bot-usage-limit-fallback',
        sessionId,
        agent: pick.agent,
        error
      })
      committed = after?.provider === pick.agent ? after : null
      if (!committed) {
        attempted.add(pick.agent)
        continue
      }
    }
    if (!committed) {
      attempted.add(pick.agent)
      deps.coordinator.recordExhausted(sessionId, pick.agent, undefined, now)
      continue
    }
    deps.coordinator.markSwitchedForCut(sessionId, cut.turnItemId)
    deps.coordinator.markContinuationPending(sessionId, cut.turnItemId, pick.agent)
    await continueAfterSwitch(deps, committed, cut, now)
    return true
  }
}

/** Sends the continue on the selected agent. A refusal leaves it pending for a later pass; a throw
 *  may have been accepted, so it is not repeated. */
async function continueAfterSwitch(
  deps: BotUsageLimitFallbackDeps,
  record: AgentSessionRecord,
  cut: HostUsageLimitCut,
  now: number
): Promise<boolean> {
  const sessionId = record.sessionId
  try {
    const mutation = await usageLimitContinueMutation({
      sessionId,
      cut: {
        turnItemId: cut.turnItemId,
        resetsAt: cut.resetsAt,
        ...(cut.resetsAt !== undefined ? { resetFromSwitch: true as const } : {})
      },
      at: now,
      expectedRuntimeFence: record.lease.runtimeFence
    })
    const sent = await deps.send(mutation)
    if (sent.ok) {
      deps.coordinator.clearContinuationPending(sessionId)
    } else {
      deps.logger.warn('continuing bot chat after fallback switch was refused', {
        scope: 'bot-usage-limit-fallback',
        sessionId,
        agent: record.provider,
        refusal: sent.refusal
      })
    }
  } catch (error) {
    deps.coordinator.clearContinuationPending(sessionId)
    deps.logger.warn('continuing bot chat after fallback switch failed', {
      scope: 'bot-usage-limit-fallback',
      sessionId,
      agent: record.provider,
      error
    })
  }
  deps.publish(sessionId)
  return true
}
