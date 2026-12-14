import { registerAcpRelayAgent } from '../../../acp/process/acp-relay-work-markers'
import { AcpAtRestCommandCatalog } from '../../../acp/discovery/acp-at-rest-commands'
import { resolveNativeChatVisualsSkillLocation } from '../../../native-chat/conversation-files/native-chat-visuals-skill-location'
import { withSupportedCodexCli } from '../../../codex/structured/launch/codex-cli-installation-error'
import { codexStructuredLaunchPart } from '../../../codex/structured/launch/codex-structured-launch-resolution'
import { claudeStructuredLaunchPart } from '../../../claude/structured/launch/claude-structured-launch-resolution'
import { withClaudeWorkspaceTrust } from '../../../claude/structured/launch/claude-structured-workspace-trust'
import { claudeNamingInvocation } from '../../../claude/conversation-naming/claude-naming-invocation'
import { createClaudeCommandCatalogProbe } from '../../../claude/command-catalog/claude-command-catalog-probe'
import { CodexStructuredSessionAdapter } from '../../../codex/structured/session-lifecycle/codex-structured-session-adapter'
import { createCodexAtRestSkillCatalog } from '../../../codex/structured/catalog/codex-at-rest-skills-probe'
import { CODEX_STRUCTURED_AGENT } from '../../../codex/structured/launch/codex-structured-agent-definition'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { agentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { agentSessionAttachmentStoreRoot } from '../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { journalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads'
import { createStructuredClaudeRuntimeAdapter } from './structured-claude-runtime-adapter'
import {
  acpConversationTitleSyncDeps,
  nameChatFromClaudeRename
} from '../naming/claude-user-rename'
import { claudeAtRestDiscovery, codexAtRestSkillRoots } from './structured-agent-at-rest-discovery'
import { acpListsCommandsAtRest } from '../../../acp/discovery/acp-model-discovery-policy'
import type { AcpLaunchSpec } from '../../../acp/launch/acp-launch-contract'
import { acpStructuredAgentDefinition } from '../../../acp/session/acp-structured-agent-definitions'
import type { SavedProviderTurnReads } from '../../../native-chat/agent-session-journal/journal-provider-turn-saved'
import { createAcpAgentConnection } from '../../../acp/process/acp-agent-connection'
import { createOpenCodeAcpConnection } from '../../../opencode/acp/opencode-acp-connection'
import { acpStructuredLaunchPart } from '../../../acp/launch/acp-structured-launch-resolution'
import { AcpStructuredSessionAdapter } from '../../../acp/session/acp-structured-session-adapter'
import { PI_RPC_RUNTIME_REGISTRATION } from '../../../pi/rpc-runtime-registration'
import {
  claudeLaunchEnvOverlay,
  claudeListingDeps
} from '../model-catalog/structured-agent-model-catalog-discovery'
import * as launch from '../launch/structured-agent-launch-composition'
import {
  STRUCTURED_AGENT_RUNTIME_CATALOG,
  type StructuredAgentRuntimeCatalogEntry
} from './structured-agent-runtime-metadata'
import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeAdapter,
  StructuredAgentRuntimeRegistration
} from './structured-agent-runtime-registration-types'

function savedProviderTurns(context: StructuredAgentAdapterContext): SavedProviderTurnReads {
  const { readers } = context.journalDatabase
  return {
    hasProviderTurn: (sessionId, nativeId, sinceFence) =>
      journalSqlReads(readers, sessionId).hasProviderTurn(nativeId, sinceFence),
    hasRecordedItem: (sessionId, itemId) =>
      journalSqlReads(readers, sessionId).hasRecordedItem(itemId)
  }
}

function createCodexAdapter(context: StructuredAgentAdapterContext): StructuredAgentRuntimeAdapter {
  const { deps, followUps, host } = context
  const providerInvocation = {
    resolveLaunchArgs: () => deps.resolveLaunchArgs('codex'),
    resolveWorkspacePath: deps.resolveWorkspacePath,
    resolveEnvironment: () => context.environment.resolveAgentEnvironment('codex'),
    refreshEnvironmentAfterMiss: context.environment.refreshAfterMissingProgram,
    ...(deps.resolveCodexCommand ? { resolveCommand: deps.resolveCodexCommand } : {})
  }
  return new CodexStructuredSessionAdapter({
    providerInvocation,
    resolveAccountKind: deps.resolveCodexAccountKind,
    atRestCommands: createCodexAtRestSkillCatalog({
      ...providerInvocation,
      ...(deps.prepareCodexCatalogProbeHome
        ? { prepareHome: deps.prepareCodexCatalogProbeHome }
        : {}),
      skillRoots: codexAtRestSkillRoots(deps)
    }),
    resolveLaunch: withSupportedCodexCli(
      launch.composeStructuredLaunch(
        CODEX_STRUCTURED_AGENT,
        launch.structuredAgentLaunchSources(context),
        codexStructuredLaunchPart({
          resolveLaunchArgs: () => deps.resolveLaunchArgs('codex'),
          savedSession: savedProviderTurns(context),
          ...(deps.prepareLaunchAccountHome
            ? { prepareLaunchAccountHome: deps.prepareLaunchAccountHome }
            : {}),
          ...(deps.resolveCodexCommand ? { resolveCommand: deps.resolveCodexCommand } : {}),
          ...(deps.sharedCodexServers ? { sharedServers: deps.sharedCodexServers } : {}),
          ...(deps.resolveCodexTopoMcp ? { resolveTopoMcp: deps.resolveCodexTopoMcp } : {}),
          ...(deps.resolveChatInstructions
            ? { resolveDeveloperInstructions: deps.resolveChatInstructions }
            : {}),
          ...(deps.resolveBrainInstructions
            ? { resolveBrainInstructions: deps.resolveBrainInstructions }
            : {})
        })
      ),
      deps.readCodexInstallation
    ),
    ...(deps.openCodexConnection ? { openConnection: deps.openCodexConnection } : {}),
    ...(deps.sharedCodexServers ? { sharedServers: deps.sharedCodexServers } : {}),
    ...(deps.codexSystemDefaultHomeSelected
      ? { systemDefaultHomeSelected: deps.codexSystemDefaultHomeSelected }
      : {}),
    ...(deps.readProcessStartTime ? { readProcessStartTime: deps.readProcessStartTime } : {}),
    ...(deps.nativeChatPromptSuggestions
      ? { promptSuggestions: deps.nativeChatPromptSuggestions }
      : {}),
    modelCatalog: agentModelCatalogStore,
    readModelCatalog: (sessionId, verifiedOnly) =>
      host()?.deps.modelCatalog?.peek(sessionId, verifiedOnly) ?? null,
    demandModelCatalog: async (sessionId, legacy) =>
      host()?.deps.modelCatalog?.demand({
        agent: 'codex',
        sessionId,
        ...(legacy ? { legacy: true } : {})
      }),
    onChildWorkEvidence: (sessionId, evidence, producer) =>
      host()?.publishChildWorkEvidence(sessionId, evidence, producer),
    onDispatchSettledLate: followUps.onDispatchSettledLate,
    // After the frame being read: what the child holds is re-derived, never published mid-frame.
    onHeldSendsChanged: ({ sessionId }) =>
      queueMicrotask(() => host()?.publishWorkChanged(sessionId)),
    logger: deps.logger,
    onEvent: (event) => {
      // Every exit, expected or not: the host ends that child's record.
      if (event.type === 'options-reported' || (event.type === 'ended' && 'cause' in event)) {
        context.deliverLifecycle(event)
      }
    }
  })
}

function createClaudeAdapter(
  context: StructuredAgentAdapterContext
): StructuredAgentRuntimeAdapter {
  const { deps, store, followUps, host } = context
  const overlay = claudeLaunchEnvOverlay(deps).resolveEnv
  const resolveAccountHome = deps.resolveAgentAccountHome
  return createStructuredClaudeRuntimeAdapter({
    store,
    ...(deps.bindClaudeRateLimits ? { bindAccountRateLimits: deps.bindClaudeRateLimits } : {}),
    namingInputs: claudeNamingInvocation(
      launch.structuredAgentLaunchSources(context),
      () => deps.resolveLaunchArgs('claude'),
      deps.resolveClaudeCommand
    ),
    resolveWorkspacePath: deps.resolveWorkspacePath,
    ...(resolveAccountHome ? { resolveAccountHome: () => resolveAccountHome('claude') } : {}),
    resolveLaunch: launch.composeStructuredLaunch(
      CLAUDE_STRUCTURED_AGENT,
      launch.structuredAgentLaunchSources(context),
      withClaudeWorkspaceTrust(
        claudeStructuredLaunchPart({
          resolveLaunchArgs: () => deps.resolveLaunchArgs('claude'),
          ...(deps.resolveClaudeCommand ? { resolveCommand: deps.resolveClaudeCommand } : {}),
          resolveAuthPolicy: deps.resolveClaudeAuthPolicy,
          attachmentDirectory: agentSessionAttachmentStoreRoot(deps.stateDirectory),
          ...(deps.claudeCliFlags ? { cliFlags: deps.claudeCliFlags } : {}),
          ...(deps.nativeChatPromptSuggestions
            ? { promptSuggestions: deps.nativeChatPromptSuggestions }
            : {}),
          ...(deps.resolveClaudeTopoMcp ? { resolveTopoMcp: deps.resolveClaudeTopoMcp } : {}),
          ...(deps.resolveChatInstructions
            ? { resolveSystemAppend: deps.resolveChatInstructions }
            : {}),
          ...(deps.resolveBrainInstructions
            ? { resolveBrainAppend: deps.resolveBrainInstructions }
            : {})
        }),
        deps.workspaceTrust
      )
    ),
    ...(deps.resolveClaudeCommand ? { resolveClaudeCommand: deps.resolveClaudeCommand } : {}),
    ...(deps.claudeCliFlags ? { claudeCliFlags: deps.claudeCliFlags } : {}),
    ...(overlay ? { resolveClaudeLaunchEnv: overlay } : {}),
    resolveClaudeInheritedEnv: context.environment.resolveBaseEnvironment,
    atRestCommandProbe: createClaudeCommandCatalogProbe(claudeListingDeps(context)),
    atRestDiscovery: claudeAtRestDiscovery(deps),
    onLifecycleEvent: context.deliverLifecycle,
    logger: deps.logger,
    onChildWorkEvidence: (sessionId, evidence, producer) =>
      host()?.publishChildWorkEvidence(sessionId, evidence, producer),
    onDispatchSettledLate: followUps.onDispatchSettledLate,
    onUserRenamed: nameChatFromClaudeRename({
      naming: deps.conversationNaming,
      logger: deps.logger
    }),
    ...(deps.openClaudeConnection ? { openClaudeConnection: deps.openClaudeConnection } : {}),
    ...(deps.readProcessStartTime ? { readProcessStartTime: deps.readProcessStartTime } : {})
  })
}

function createAcpAdapter(
  spec: AcpLaunchSpec
): StructuredAgentRuntimeRegistration['createAdapter'] {
  registerAcpRelayAgent(spec)
  return (context) => {
    const { deps, followUps } = context
    const savedSession = savedProviderTurns(context)
    const definition = acpStructuredAgentDefinition(spec)
    const sources = launch.structuredAgentLaunchSources(context)
    const part = acpStructuredLaunchPart(spec, {
      savedSession,
      ...deps.acpLaunchCommand,
      resolveLaunchArgs: () => deps.resolveLaunchArgs(spec.agent),
      dataDirectory: deps.stateDirectory,
      logger: deps.logger
    })
    return new AcpStructuredSessionAdapter({
      spec,
      textTaskLaunch: {
        resolveEnvironment: sources.resolveBaseEnvironment,
        resolveLaunchEnv: sources.resolveAgentLaunchEnv,
        resolveCommandSettings: sources.resolveCommandSettings,
        refreshEnvironmentAfterMiss: sources.refreshAfterMissingProgram,
        ...deps.acpLaunchCommand,
        dataDirectory: deps.stateDirectory
      },
      // A throwaway session in the chat's folder reports the commands that chat gets.
      ...(acpListsCommandsAtRest(spec.modelDiscovery)
        ? {
            atRestCommands: new AcpAtRestCommandCatalog(spec, {
              ...deps.acpLaunchCommand,
              resolveWorkspacePath: deps.resolveWorkspacePath,
              resolveEnvironment: context.environment.resolveBaseEnvironment,
              refreshEnvironmentAfterMiss: context.environment.refreshAfterMissingProgram,
              resolveLaunchEnv: deps.resolveAgentLaunchEnv,
              resolveCommandSettings: deps.resolveAgentCommandSettings,
              dataDirectory: deps.stateDirectory,
              resolveVisualsSkill: () =>
                deps.nativeChatVisuals && deps.nativeChatVisuals.isEnabled?.() !== false
                  ? resolveNativeChatVisualsSkillLocation()
                  : Promise.resolve(null),
              logger: deps.logger
            })
          }
        : {}),
      resolveLaunch: launch.composeStructuredLaunch(definition, sources, part),
      readLaunch: launch.composeStructuredLaunchRead(definition, sources, part),
      dataDirectory: deps.stateDirectory,
      resolveLaunchArgs: () => deps.resolveLaunchArgs(spec.agent),
      connect:
        deps.openAcpConnection ??
        (spec.agent === 'opencode' || spec.agent === 'opencode2'
          ? createOpenCodeAcpConnection
          : createAcpAgentConnection),
      onChildWorkEvidence: (sessionId, evidence, producer) =>
        context.host()?.publishChildWorkEvidence(sessionId, evidence, producer),
      keptWork: async (sessionId) => {
        const work = await context.host()?.currentWork(sessionId)
        // The oldest unanswered send is the prompt the agent owes; later ones are queued behind it.
        const sends = work?.restatedSubmissions() ?? []
        const send = sends[0]
        const turn = work?.activeTurn()
        const body = turn?.item.body
        const sentAt =
          body?.kind === 'turn' ? (body.requestedAt ?? body.startedAt) : send?.submittedAt
        return {
          turnId: turn?.turnId ?? null,
          unansweredSendId: send?.clientMessageId ?? null,
          unansweredSendIds: sends.map((s) => s.clientMessageId),
          sentAt: sentAt ?? null
        }
      },
      ...(deps.readProcessStartTime ? { readProcessStartTime: deps.readProcessStartTime } : {}),
      onDispatchSettledLate: followUps.onDispatchSettledLate,
      persistResumePoint: async ({ sessionId, fence, handle }) => {
        await context.store.updateRecord(sessionId, {
          kind: 'resume-point',
          args: { fence, handle, now: Date.now() }
        })
      },
      logger: deps.logger,
      ...acpConversationTitleSyncDeps({
        source: spec.agent,
        store: context.store,
        naming: deps.conversationNaming,
        logger: deps.logger
      }),
      onEvent: context.deliverLifecycle
    })
  }
}

function registrationWithAdapter(
  entry: StructuredAgentRuntimeCatalogEntry
): StructuredAgentRuntimeRegistration {
  // Keep overrides visible through both the metadata and full-registration views.
  switch (entry.kind) {
    case 'pi':
      return PI_RPC_RUNTIME_REGISTRATION
    case 'codex':
      return Object.assign(entry.metadata, { createAdapter: createCodexAdapter })
    case 'claude':
      return Object.assign(entry.metadata, { createAdapter: createClaudeAdapter })
    case 'acp':
      return Object.assign(entry.metadata, { createAdapter: createAcpAdapter(entry.spec) })
  }
}

export const STRUCTURED_AGENT_RUNTIME_REGISTRATIONS: readonly StructuredAgentRuntimeRegistration[] =
  STRUCTURED_AGENT_RUNTIME_CATALOG.map(registrationWithAdapter)

/** The registration of `agent`; null for an agent this runtime does not drive. */
export function structuredAgentRuntimeRegistration(
  agent: string
): StructuredAgentRuntimeRegistration | null {
  return (
    STRUCTURED_AGENT_RUNTIME_REGISTRATIONS.find(({ definition }) => definition.agent === agent) ??
    null
  )
}
