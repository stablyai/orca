import { AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY as QUEUED_MESSAGES } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { pendingStructuredSessionPrompts } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { structuredAgentSessionQueueEnabled } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { botQueueFollowUps } from '../../../../../shared/bots/settings/bot-follow-up-behavior'
import {
  resolveTabSourceHostId,
  resolveWorkspaceAgent,
  workspaceMayHaveAgent
} from '../../../../../shared/bots/work/workspace-agent-resolution'
import { nativeChatQueueFollowUps } from '../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { findStructuredAgentSessionReadOwner } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-registry'
import { readBots, readBotsEnabled, refreshBotHost } from '@/lib/bot-catalog'
import {
  readBotHostListed,
  readBotHostListFailed,
  readBotHostState
} from '@/lib/bot-catalog-snapshot'
import { readLocalRuntimeCapabilitiesOrUnknown } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { sharedBotHostFor } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { readHostStructuredAgents } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { structuredAgentSteerInterrupts } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { structuredAgentSessionHostSupports } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import {
  executionHostIdForStructuredTarget,
  resolveStructuredAgentSessionOwner,
  structuredAgentSessionTargetForHost,
  structuredAgentSessionTargetForTab
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { runtimeEnvironmentSupportsCapabilities } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import {
  peekRuntimeEnvironmentCapability,
  readCachedRuntimeEnvironmentCapability
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { checkStructuredMessageHost } from '@/lib/agent-session/messaging/structured-message-host'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store/index'
import {
  readRuntimeHostStatusEntry,
  readRuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { structuredAgentSessionLaunchHasRetainedInput } from '../launch/structured-agent-session-launch-input'
import { getStructuredAgentSessionLaunchLifecycle } from '../launch/structured-agent-session-launch-registry'
import type { StructuredSessionOtherWindowFallback } from './agent-message-target'

export type ResolvedStructuredMessageDelivery =
  | { kind: 'resolved'; delivery: 'queue-if-active' | undefined; runtime: RuntimeClientTarget }
  | { kind: 'not-ready' }
  | { kind: 'not-writable' }

export function resolveStructuredSessionTab(
  worktreeId: string,
  sessionId: string,
  otherWindow?: StructuredSessionOtherWindowFallback
): { tab: Pick<Tab, 'entityId' | 'agentSessionAgent'>; runtime: RuntimeClientTarget } | null {
  const state = useAppStore.getState()
  const tab = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
    (candidate) => candidate.contentType === 'agent-session' && candidate.entityId === sessionId
  )
  if (tab) {
    const runtime = structuredAgentSessionTargetForTab(state, tab)
    return runtime ? { tab, runtime } : null
  }
  if (!otherWindow) {
    return null
  }
  const runtime =
    structuredAgentSessionTargetForHost(otherWindow.hostId) ??
    structuredAgentSessionTargetForHost(resolveStructuredAgentSessionOwner(state, worktreeId))
  return runtime
    ? { tab: { entityId: sessionId, agentSessionAgent: otherWindow.agentSessionAgent }, runtime }
    : null
}

export function isStructuredSessionStarting(worktreeId: string, sessionId: string): boolean {
  const lifecycle = getStructuredAgentSessionLaunchLifecycle(worktreeId, sessionId)
  return (
    lifecycle === 'pending' ||
    (lifecycle === 'visibility-unknown' &&
      !structuredAgentSessionLaunchHasRetainedInput(worktreeId, sessionId))
  )
}

function sameRuntimeTarget(left: RuntimeClientTarget, right: RuntimeClientTarget): boolean {
  return (
    left.kind === right.kind &&
    (left.kind === 'local' ||
      (right.kind === 'environment' && left.environmentId === right.environmentId))
  )
}

function resolveQueueFollowUpsPreference(
  worktreeId: string,
  runtime: RuntimeClientTarget
): boolean | Promise<boolean> {
  const settings = useAppStore.getState().settings
  const chatQueues = nativeChatQueueFollowUps(settings)
  const botQueues = botQueueFollowUps(settings)
  if (!readBotsEnabled() || !workspaceMayHaveAgent(worktreeId) || chatQueues === botQueues) {
    return chatQueues
  }
  const hostId = getRuntimeTargetHostId(runtime)
  if (resolveWorkspaceAgent(readBots(), worktreeId, hostId) !== null) {
    return botQueues
  }
  if (
    readBotHostListed(hostId) ||
    readBotHostListFailed(hostId) ||
    readBotHostState(hostId) !== 'live'
  ) {
    return chatQueues
  }
  return refreshBotHost(hostId)
    .catch(() => {})
    .then(() => {
      const current = useAppStore.getState().settings
      return readBotsEnabled() && resolveWorkspaceAgent(readBots(), worktreeId, hostId) !== null
        ? botQueueFollowUps(current)
        : nativeChatQueueFollowUps(current)
    })
}

function wantsStructuredMessageQueue(
  worktreeId: string,
  sessionId: string,
  tab: Pick<Tab, 'agentSessionAgent'>,
  runtime: RuntimeClientTarget,
  queueFollowUps: boolean
): boolean {
  const summary = getStructuredAgentSessionStatusFeed(runtime).getSnapshot().get(sessionId)
  const agent = summary?.agent ?? tab.agentSessionAgent
  const hostId = resolveTabSourceHostId(
    readBots(),
    worktreeId,
    executionHostIdForStructuredTarget(runtime)
  )
  const hostAgent = agent
    ? readHostStructuredAgents(hostId, readRuntimeStatuses())?.find((row) => row.agent === agent)
    : undefined
  const followUpsQueue =
    queueFollowUps || structuredAgentSteerInterrupts(hostAgent, summary?.steering)
  const snapshot = findStructuredAgentSessionReadOwner(sessionId, runtime)?.getSnapshot()
  // Ignore disconnected or stale released snapshots; only live ready state can override preferences.
  const readyState = snapshot?.current && snapshot.state.status === 'ready' ? snapshot.state : null
  if (!followUpsQueue && !readyState?.queuedMessages?.length) {
    return false
  }
  const prompts = readyState
    ? pendingStructuredSessionPrompts({
        journalItems: readyState.items,
        currentRequests: readyState.currentRequests,
        actionablePromptIds: readyState.actionablePromptIds
      })
    : []
  return structuredAgentSessionQueueEnabled(
    followUpsQueue,
    readyState ?? { queuedMessages: null },
    prompts
  )
}

function cachedHostQueuesMessages(target: RuntimeClientTarget): boolean | null {
  if (target.kind === 'local') {
    const capabilities = readLocalRuntimeCapabilitiesOrUnknown()
    return capabilities === null ? null : capabilities.includes(QUEUED_MESSAGES)
  }
  const envId = target.environmentId
  const statusEntry = readRuntimeHostStatusEntry(envId)
  if (statusEntry && !isRuntimeHostContactRevoked(statusEntry)) {
    const snap = statusEntry.snapshot
    if (snap?.verification === 'verified' && statusEntry.status) {
      return statusEntry.status.capabilities?.includes(QUEUED_MESSAGES) === true
    }
    if (snap?.transport === 'disconnected' || snap?.verification === 'unavailable') {
      const lastStatus = lastVerifiedRuntimeStatus(statusEntry)
      if (lastStatus) {
        return lastStatus.capabilities?.includes(QUEUED_MESSAGES) === true
      }
      const cached = readCachedRuntimeEnvironmentCapability(envId, QUEUED_MESSAGES)
      return cached !== null ? cached : sharedBotHostFor(target) !== null ? false : null
    }
  }
  const shared = sharedBotHostFor(target)
  if (shared && shared.link !== 'live') {
    // Away shared bot hosts hold messages offline; read cached support instead of stalling on status.get.
    return readCachedRuntimeEnvironmentCapability(envId, QUEUED_MESSAGES) === true
  }
  // Keep both positive and negative TTL answers so legacy remote hosts do not re-probe on every send.
  return peekRuntimeEnvironmentCapability(envId, QUEUED_MESSAGES) ?? null
}

function probeHostQueuesMessages(
  target: RuntimeClientTarget
): Promise<{ kind: 'supported'; supported: boolean } | { kind: 'unreachable' }> {
  if (target.kind === 'local') {
    return structuredAgentSessionHostSupports(target, QUEUED_MESSAGES)
      .catch(() => false)
      .then((supported) => ({ kind: 'supported', supported }))
  }
  if (sharedBotHostFor(target) !== null) {
    return runtimeEnvironmentSupportsCapabilities(
      target.environmentId,
      [QUEUED_MESSAGES],
      undefined,
      [QUEUED_MESSAGES]
    )
      .then(([supported]) => ({ kind: 'supported' as const, supported: supported === true }))
      .catch(() => ({ kind: 'supported' as const, supported: false }))
  }
  // The status owner shares the connection attempt with the send, even across separate IPC calls.
  return checkStructuredMessageHost(target.environmentId)
    .then((status) => ({
      kind: 'supported' as const,
      supported: status?.capabilities?.includes(QUEUED_MESSAGES) === true
    }))
    .catch(() => ({ kind: 'unreachable' as const }))
}

export function resolveStructuredMessageDelivery(
  worktreeId: string,
  sessionId: string,
  tab: Pick<Tab, 'entityId' | 'agentSessionAgent'>,
  runtime: RuntimeClientTarget,
  canReenter = true,
  otherWindow?: StructuredSessionOtherWindowFallback
): ResolvedStructuredMessageDelivery | Promise<ResolvedStructuredMessageDelivery> {
  const continueWithTarget = (
    targetTab: Pick<Tab, 'entityId' | 'agentSessionAgent'>,
    targetRuntime: RuntimeClientTarget,
    queueFollowUps: boolean
  ): ResolvedStructuredMessageDelivery | Promise<ResolvedStructuredMessageDelivery> => {
    if (
      !wantsStructuredMessageQueue(worktreeId, sessionId, targetTab, targetRuntime, queueFollowUps)
    ) {
      return { kind: 'resolved', delivery: undefined, runtime: targetRuntime }
    }
    const cachedSupport = cachedHostQueuesMessages(targetRuntime)
    if (cachedSupport !== null) {
      return {
        kind: 'resolved',
        delivery: cachedSupport ? 'queue-if-active' : undefined,
        runtime: targetRuntime
      }
    }
    return probeHostQueuesMessages(targetRuntime).then((probe) => {
      const current = resolveStructuredSessionTab(worktreeId, sessionId, otherWindow)
      if (!current) {
        return { kind: 'not-writable' }
      }
      if (isStructuredSessionStarting(worktreeId, sessionId)) {
        return { kind: 'not-ready' }
      }
      if (!sameRuntimeTarget(current.runtime, targetRuntime)) {
        if (canReenter) {
          return resolveStructuredMessageDelivery(
            worktreeId,
            sessionId,
            current.tab,
            current.runtime,
            false,
            otherWindow
          )
        }
        const stillQueues = wantsStructuredMessageQueue(
          worktreeId,
          sessionId,
          current.tab,
          current.runtime,
          queueFollowUps
        )
        return {
          kind: 'resolved',
          delivery:
            stillQueues && cachedHostQueuesMessages(current.runtime) === true
              ? 'queue-if-active'
              : undefined,
          runtime: current.runtime
        }
      }
      if (probe.kind === 'unreachable') {
        return { kind: 'not-writable' }
      }
      const stillQueues = wantsStructuredMessageQueue(
        worktreeId,
        sessionId,
        current.tab,
        current.runtime,
        queueFollowUps
      )
      return {
        kind: 'resolved',
        delivery: stillQueues && probe.supported ? 'queue-if-active' : undefined,
        runtime: current.runtime
      }
    })
  }

  const queueFollowUps = resolveQueueFollowUpsPreference(worktreeId, runtime)
  if (typeof queueFollowUps === 'boolean') {
    return continueWithTarget(tab, runtime, queueFollowUps)
  }
  return queueFollowUps.then((resolvedPreference) => {
    const current = resolveStructuredSessionTab(worktreeId, sessionId, otherWindow)
    if (!current) {
      return { kind: 'not-writable' }
    }
    if (isStructuredSessionStarting(worktreeId, sessionId)) {
      return { kind: 'not-ready' }
    }
    return !sameRuntimeTarget(current.runtime, runtime) && canReenter
      ? resolveStructuredMessageDelivery(
          worktreeId,
          sessionId,
          current.tab,
          current.runtime,
          false,
          otherWindow
        )
      : continueWithTarget(current.tab, current.runtime, resolvedPreference)
  })
}
