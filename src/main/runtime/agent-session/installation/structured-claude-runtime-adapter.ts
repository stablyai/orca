import type { NativeChatClaudeRemoteControl } from '../../../../shared/native-chat/settings/native-chat-claude-remote-control'
import {
  agentSessionProviderHandleChainHead,
  agentSessionProviderHandlesEqual
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { ClaudeEnvDeps } from '../../../claude/structured/launch/claude-structured-child-env'
import { ClaudeStructuredSessionAdapter } from '../../../claude/structured/claude-structured-session-adapter'
import type { ClaudeStructuredSessionAdapterDeps } from '../../../claude/structured/claude-structured-session-state'
import type { ClaudeStructuredSessionEvent } from '../../../claude/structured/lifecycle/claude-structured-session-event'
import { claudeProviderHandleLink } from '../../../claude/structured/lifecycle/claude-structured-owner-identity'
import type { StructuredAgentSessionLifecycleEvent } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'

import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import {
  ClaudeAtRestCommandCatalog,
  type ClaudeAtRestCommandsDeps
} from '../../../claude/command-catalog/claude-at-rest-commands'
import type { ClaudeCommandCatalogProbe } from '../../../claude/command-catalog/claude-command-catalog-probe'
import { openClaudeStreamJsonConnection } from '../../../claude/claude-stream-json-connection'
import {
  CLAUDE_MCP_CONFIG_FLAG,
  claudeManagedSettingsRefuse,
  type ClaudeCliFlagSupport
} from '../../../claude/cli-capabilities/claude-cli-flag-support'
import { noteClaudeMcpConfigRefused } from '../../../mcp-servers/mcp-agent-problems'
import { prewarmClaudeCliFlags } from '../../../claude/cli-capabilities/claude-cli-flag-prewarm'
import {
  claudeCliLaunchOf,
  learnClaudeMcpServersDeliveryRefusal
} from '../../../claude/structured/launch/claude-structured-launch-flags'

export type StructuredClaudeRuntimeAdapterDeps = {
  store: AgentSessionRecordStore
  /** Orca's Remote Control setting, read at each chat start; absent follows Claude Code's own. */
  resolveClaudeRemoteControl?: () => NativeChatClaudeRemoteControl
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  resolveAccountHome?: ClaudeAtRestCommandsDeps['resolveAccountHome']
  resolveLaunch: ClaudeStructuredSessionAdapterDeps['resolveLaunch']
  namingInputs?: ClaudeStructuredSessionAdapterDeps['namingInputs']
  /** The binary and env the startup version prewarm asks, as a launch would. */
  resolveClaudeCommand?: ClaudeEnvDeps['resolveCommand']
  resolveClaudeLaunchEnv?: () => Promise<Record<string, string>> | Record<string, string>
  /** The env a Claude child inherits before auth stripping; absent inherits Orca's own. */
  resolveClaudeInheritedEnv?: () => Promise<Record<string, string>>
  /** Asks Claude for a chat's `/` menu while it isn't running; absent reads the folders. */
  atRestCommandProbe?: ClaudeCommandCatalogProbe
  /** The resting chat's discovery flags, so the probe lists what its launch would load. */
  atRestDiscovery?: ClaudeAtRestCommandsDeps['discovery']
  /** Which version-gated flags a Claude CLI takes; absent never passes one. */
  claudeCliFlags?: ClaudeCliFlagSupport
  openClaudeConnection?: ClaudeStructuredSessionAdapterDeps['openConnection']
  bindAccountRateLimits?: ClaudeStructuredSessionAdapterDeps['bindAccountRateLimits']
  readProcessStartTime?: ClaudeStructuredSessionAdapterDeps['readProcessStartTime']
  onLifecycleEvent: (event: StructuredAgentSessionLifecycleEvent) => void
  onDispatchSettledLate?: ClaudeStructuredSessionAdapterDeps['onDispatchSettledLate']
  onUserRenamed?: ClaudeStructuredSessionAdapterDeps['onUserRenamed']
  onChildWorkEvidence?: ClaudeStructuredSessionAdapterDeps['onChildWorkEvidence']
  backgroundCompaction?: ClaudeStructuredSessionAdapterDeps['backgroundCompaction']
  logger?: ClaudeStructuredSessionAdapterDeps['logger']
}

/** The adapter events the host's lifecycle handler consumes, in the host's vocabulary. */
export function structuredClaudeLifecycleEvent(
  event: ClaudeStructuredSessionEvent
): StructuredAgentSessionLifecycleEvent | null {
  if (
    event.type === 'options-reported' ||
    event.type === 'retiring' ||
    event.type === 'provider-remote-control'
  ) {
    return event
  }
  // Every exit of a child with an identity, expected or not: the host ends that child's record.
  if (
    event.type === 'ended' &&
    event.cause !== undefined &&
    event.fence !== undefined &&
    event.acquisitionGeneration
  ) {
    return {
      type: 'ended',
      sessionId: event.sessionId,
      reason: event.reason,
      ...(event.failure ? { failure: event.failure } : {}),
      cause: event.cause,
      ...(event.deathEvidenceKind ? { deathEvidenceKind: event.deathEvidenceKind } : {}),
      ...(event.outcomeLost ? { outcomeLost: true as const } : {}),
      fence: event.fence,
      acquisitionGeneration: event.acquisitionGeneration,
      // The instant the translator ended the open turn at; the host reads the exit's turn by it.
      ...(event.observedAt === undefined ? {} : { observedAt: event.observedAt })
    }
  }
  return null
}

export function createStructuredClaudeRuntimeAdapter(
  deps: StructuredClaudeRuntimeAdapterDeps
): ClaudeStructuredSessionAdapter {
  const { store } = deps
  if (deps.claudeCliFlags) {
    // Before any chat launches, so the first one rarely waits on the version check.
    void prewarmClaudeCliFlags({
      cliFlags: deps.claudeCliFlags,
      store,
      ...(deps.resolveClaudeCommand ? { resolveCommand: deps.resolveClaudeCommand } : {}),
      ...(deps.resolveClaudeLaunchEnv ? { resolveEnv: deps.resolveClaudeLaunchEnv } : {}),
      ...(deps.resolveClaudeInheritedEnv
        ? { resolveInheritedEnv: deps.resolveClaudeInheritedEnv }
        : {})
    })
  }
  return new ClaudeStructuredSessionAdapter({
    atRestCommands: new ClaudeAtRestCommandCatalog({
      resolveWorkspacePath: deps.resolveWorkspacePath,
      ...(deps.resolveAccountHome ? { resolveAccountHome: deps.resolveAccountHome } : {}),
      ...(deps.atRestCommandProbe ? { probe: deps.atRestCommandProbe } : {}),
      ...(deps.atRestDiscovery ? { discovery: deps.atRestDiscovery } : {})
    }),
    resolveLaunch: deps.resolveLaunch,
    remoteControlStart: (sessionId) => ({
      choice: store.getRecord(sessionId)?.providerRemoteControl,
      setting: deps.resolveClaudeRemoteControl?.() ?? 'claude-code'
    }),
    ...(deps.bindAccountRateLimits ? { bindAccountRateLimits: deps.bindAccountRateLimits } : {}),
    ...(deps.namingInputs
      ? {
          namingInputs: deps.namingInputs,
          namingRecord: (sessionId: string) => store.getRecord(sessionId)
        }
      : {}),
    persistHandle: async ({ sessionId, providerSessionId, leafUuid, fence }) => {
      const record = store.getRecord(sessionId)
      const currentFence = record?.lease.runtimeFence ?? fence
      const head = record ? agentSessionProviderHandleChainHead(record.providerHandleChain) : null
      if (!head) {
        // Only a start's created/adopted link opens a chain; nothing was committed, so there is no resume point to advance.
        return
      }
      if (
        agentSessionProviderHandlesEqual(
          head.handle,
          claudeProviderHandle(providerSessionId, leafUuid)
        ) &&
        (head.mintedAtFence === currentFence || record?.lease.provenHandleLinkId === head.linkId)
      ) {
        return
      }
      const observedAt = Date.now()
      await store.updateRecord(sessionId, {
        kind: 'provider-handle',
        args: {
          fence: currentFence,
          link: claudeProviderHandleLink({
            sessionId: providerSessionId,
            leafUuid,
            resumed: true,
            fence: currentFence,
            observedAt
          }),
          now: observedAt
        }
      })
    },
    persistResumePoint: async ({ sessionId, providerSessionId, leafUuid, fence }) => {
      await store.updateRecord(sessionId, {
        kind: 'resume-point',
        args: {
          fence,
          handle: claudeProviderHandle(providerSessionId, leafUuid),
          now: Date.now()
        }
      })
    },
    onEvent: (event) => {
      const lifecycle = structuredClaudeLifecycleEvent(event)
      if (lifecycle) {
        deps.onLifecycleEvent(lifecycle)
      }
    },
    ...(deps.onDispatchSettledLate ? { onDispatchSettledLate: deps.onDispatchSettledLate } : {}),
    ...(deps.onUserRenamed ? { onUserRenamed: deps.onUserRenamed } : {}),
    ...(deps.onChildWorkEvidence ? { onChildWorkEvidence: deps.onChildWorkEvidence } : {}),
    ...(deps.backgroundCompaction ? { backgroundCompaction: deps.backgroundCompaction } : {}),
    ...(deps.logger ? { logger: deps.logger } : {}),
    ...openClaudeConnectionOf(deps),
    ...(deps.readProcessStartTime ? { readProcessStartTime: deps.readProcessStartTime } : {})
  })
}

/** Watch flag-refusal exits so the next start omits the unsupported flag. */
export function openClaudeConnectionOf(
  deps: Pick<StructuredClaudeRuntimeAdapterDeps, 'openClaudeConnection' | 'claudeCliFlags'>
): Pick<ClaudeStructuredSessionAdapterDeps, 'openConnection'> {
  const support = deps.claudeCliFlags
  if (!support) {
    return deps.openClaudeConnection ? { openConnection: deps.openClaudeConnection } : {}
  }
  const open = deps.openClaudeConnection ?? openClaudeStreamJsonConnection
  return {
    openConnection: async (launch, handlers = {}, ...rest) => {
      const connection = await open(
        launch,
        {
          ...handlers,
          // Every argument passes through, so one the connection adds later still reaches the session.
          onExit: (...args) => {
            support.observeExit(claudeCliLaunchOf(launch), args[0])
            if (claudeManagedSettingsRefuse(args[0], CLAUDE_MCP_CONFIG_FLAG.option)) {
              noteClaudeMcpConfigRefused(true)
            }
            handlers.onExit?.(...args)
          }
        },
        ...rest
      )
      learnClaudeMcpServersDeliveryRefusal(support, launch, connection)
      return connection
    }
  }
}
