import { registerAcpRelayAgent } from '../../../acp/process/acp-relay-work-markers'
import { freshCatalogListsModel } from '../model-catalog/fresh-model-listing'
import { withSupportedCodexCli } from '../../../codex/structured/launch/codex-cli-installation-error'
import { codexStructuredLaunchPart } from '../../../codex/structured/launch/codex-structured-launch-resolution'
import { claudeStructuredLaunchPart } from '../../../claude/structured/launch/claude-structured-launch-resolution'
import { withClaudeWorkspaceTrust } from '../../../claude/structured/launch/claude-structured-workspace-trust'
import { withCursorAcpWorkspaceTrust } from '../../../cursor/cursor-acp-workspace-trust'
import { claudeNamingInvocation } from '../../../claude/conversation-naming/claude-naming-invocation'
import { createClaudeCommandCatalogProbe } from '../../../claude/command-catalog/claude-command-catalog-probe'
import { CodexStructuredSessionAdapter } from '../../../codex/structured/session-lifecycle/codex-structured-session-adapter'
import { createCodexAtRestSkillCatalog } from '../../../codex/structured/catalog/codex-at-rest-skills-probe'
import { CODEX_STRUCTURED_AGENT } from '../../../codex/structured/launch/codex-structured-agent-definition'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { agentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { journalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads'
import { createStructuredClaudeRuntimeAdapter } from './structured-claude-runtime-adapter'
import {
  acpConversationTitleSyncDeps,
  nameChatFromClaudeRename
} from '../naming/claude-user-rename'
import {
  acpAtRestCommandCatalog,
  claudeAtRestDiscovery,
  codexAtRestSkillRoots
} from './structured-agent-at-rest-discovery'
import type { AcpLaunchSpec } from '../../../acp/launch/acp-launch-contract'
import { acpStructuredAgentDefinition } from '../../../acp/session/acp-structured-agent-definitions'
import type { SavedProviderTurnReads } from '../../../native-chat/agent-session-journal/chat-reads/journal-provider-turn-saved'
import { createAcpAgentConnection } from '../../../acp/process/acp-agent-connection'
import { createOpenCodeAcpConnection } from '../../../opencode/acp/opencode-acp-connection'
import { acpStructuredLaunchPart } from '../../../acp/launch/acp-structured-launch-resolution'
import { AcpStructuredSessionAdapter } from '../../../acp/session/acp-structured-session-adapter'
import { restoreRejectedGjcSendModel } from '../../../native-chat/agent-session-wire/options/structured-agent-session-rejected-model'
import { PI_RPC_RUNTIME_REGISTRATION } from '../../../pi/rpc-runtime-registration'
import { MUSE_MSP_RUNTIME_REGISTRATION } from './muse-msp-runtime-registration'
import { ZCODE_RUNTIME_REGISTRATION } from './zcode-runtime-registration'
import {
  claudeLaunchEnvOverlay,
  claudeListingDeps
} from '../model-catalog/structured-agent-model-catalog-discovery'
import {
  composeStructuredLaunch,
  composeStructuredLaunchRead,
  structuredAgentLaunchSources
} from '../launch/structured-agent-launch-composition'
import {
  acpMetadata,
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

function optionalBackgroundCompaction(backgroundCompaction?: () => boolean): {
  backgroundCompaction?: () => boolean
} {
  return backgroundCompaction ? { backgroundCompaction } : {}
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
      composeStructuredLaunch(
        CODEX_STRUCTURED_AGENT,
        structuredAgentLaunchSources(context),
        codexStructuredLaunchPart({
          resolveLaunchArgs: () => deps.resolveLaunchArgs('codex'),
          savedSession: savedProviderTurns(context),
          ...(deps.prepareLaunchAccountHome
            ? { prepareLaunchAccountHome: deps.prepareLaunchAccountHome }
            : {}),
          ...(deps.resolveCodexCommand ? { resolveCommand: deps.resolveCodexCommand } : {}),
          ...(deps.sharedCodexServers ? { sharedServers: deps.sharedCodexServers } : {}),
          ...(deps.workspaceTrust ? { workspaceTrust: deps.workspaceTrust } : {}),
          ...optionalBackgroundCompaction(deps.nativeChatBackgroundCompaction)
        })
      ),
      deps.readCodexInstallation
    ),
    ...(deps.openCodexConnection ? { openConnection: deps.openCodexConnection } : {}),
    ...(deps.sharedCodexServers ? { sharedServers: deps.sharedCodexServers } : {}),
    ...optionalBackgroundCompaction(deps.nativeChatBackgroundCompaction),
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
      structuredAgentLaunchSources(context),
      () => deps.resolveLaunchArgs('claude'),
      deps.resolveClaudeCommand
    ),
    resolveWorkspacePath: deps.resolveWorkspacePath,
    ...(resolveAccountHome ? { resolveAccountHome: () => resolveAccountHome('claude') } : {}),
    resolveLaunch: composeStructuredLaunch(
      CLAUDE_STRUCTURED_AGENT,
      structuredAgentLaunchSources(context),
      withClaudeWorkspaceTrust(
        claudeStructuredLaunchPart({
          resolveLaunchArgs: () => deps.resolveLaunchArgs('claude'),
          ...(deps.resolveClaudeCommand ? { resolveCommand: deps.resolveClaudeCommand } : {}),
          resolveAuthPolicy: deps.resolveClaudeAuthPolicy,
          ...(deps.nativeChatClaudeArtifactTool
            ? { artifactTool: deps.nativeChatClaudeArtifactTool }
            : {}),
          ...(deps.claudeCliFlags ? { cliFlags: deps.claudeCliFlags } : {}),
          ...(deps.nativeChatPromptSuggestions
            ? { promptSuggestions: deps.nativeChatPromptSuggestions }
            : {}),
          ...optionalBackgroundCompaction(deps.nativeChatBackgroundCompaction)
        }),
        deps.workspaceTrust
      )
    ),
    ...optionalBackgroundCompaction(deps.nativeChatBackgroundCompaction),
    ...(deps.resolveClaudeCommand ? { resolveClaudeCommand: deps.resolveClaudeCommand } : {}),
    ...(deps.claudeCliFlags ? { claudeCliFlags: deps.claudeCliFlags } : {}),
    ...(overlay ? { resolveClaudeLaunchEnv: overlay } : {}),
    resolveClaudeInheritedEnv: context.environment.resolveBaseEnvironment,
    atRestCommandProbe: createClaudeCommandCatalogProbe(claudeListingDeps(context)),
    atRestDiscovery: claudeAtRestDiscovery(deps),
    onLifecycleEvent: context.deliverLifecycle,
    logger: deps.logger,
    onChildWorkEvidence: (...args) => host()?.publishChildWorkEvidence(...args),
    onDispatchSettledLate: followUps.onDispatchSettledLate,
    onHeldSendsChanged: ({ sessionId }) => host()?.publishWorkChanged(sessionId),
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
    const sources = structuredAgentLaunchSources(context)
    const rawPart = acpStructuredLaunchPart(spec, {
      savedSession,
      ...deps.acpLaunchCommand,
      resolveLaunchArgs: () => deps.resolveLaunchArgs(spec.agent),
      dataDirectory: deps.stateDirectory,
      ...optionalBackgroundCompaction(deps.nativeChatBackgroundCompaction),
      logger: deps.logger
    })
    const part =
      spec.agent === 'cursor' ? withCursorAcpWorkspaceTrust(rawPart, deps.workspaceTrust) : rawPart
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
      ...acpAtRestCommandCatalog(spec, context),
      resolveLaunch: composeStructuredLaunch(definition, sources, part),
      readLaunch: composeStructuredLaunchRead(definition, sources, part),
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
      freshlyListsModel: (sessionId, model) =>
        freshCatalogListsModel(context.host()?.deps.modelCatalog, {
          agent: spec.agent,
          sessionId,
          model
        }),
      hasActiveWorkerDispatch: deps.hasActiveWorkerDispatch,
      restoreRejectedGjcModel: async ({ sessionId, fence, rejected, previous }) => {
        const restored = await restoreRejectedGjcSendModel(context.store, {
          sessionId,
          fence,
          rejected,
          previous,
          now: Date.now
        })
        if (restored) {
          context.host()?.publishWorkChanged(sessionId)
        }
      },
      ...optionalBackgroundCompaction(deps.nativeChatBackgroundCompaction),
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
    case 'muse':
      return MUSE_MSP_RUNTIME_REGISTRATION
    case 'zcode':
      return ZCODE_RUNTIME_REGISTRATION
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
export function createCustomAcpRuntimeRegistration(
  spec: AcpLaunchSpec
): StructuredAgentRuntimeRegistration {
  return Object.assign(acpMetadata(spec), { createAdapter: createAcpAdapter(spec) })
}
