import { CodexStructuredSessionAdapter } from '../../../../codex/structured/session-lifecycle/codex-structured-session-adapter'
import { createCodexAtRestSkillCatalog } from '../../../../codex/structured/catalog/codex-at-rest-skills-probe'
import { CODEX_STRUCTURED_AGENT } from '../../../../codex/structured/launch/codex-structured-agent-definition'
import { codexStructuredLaunchPart } from '../../../../codex/structured/launch/codex-structured-launch-resolution'
import { withSupportedCodexCli } from '../../../../codex/structured/launch/codex-cli-installation-error'
import type { SavedProviderTurnReads } from '../../../../native-chat/agent-session-journal/journal-provider-turn-saved'
import { journalSqlReads } from '../../../../native-chat/agent-session-journal/journal-sql-reads'
import { agentModelCatalogStore } from '../../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import {
  composeStructuredLaunch,
  structuredAgentLaunchSources
} from '../../../launch/structured-agent-launch-composition'
import type { StructuredAgentAdapterContext } from './structured-agent-runtime-registration-types'
import type { StructuredAgentRuntimeAdapter } from './structured-agent-runtime-registration-types'
import { codexAtRestSkillRoots } from './structured-agent-at-rest-discovery'

export function savedProviderTurns(context: StructuredAgentAdapterContext): SavedProviderTurnReads {
  const { readers } = context.journalDatabase
  return {
    hasProviderTurn: (sessionId, nativeId, sinceFence) =>
      journalSqlReads(readers, sessionId).hasProviderTurn(nativeId, sinceFence),
    hasRecordedItem: (sessionId, itemId) =>
      journalSqlReads(readers, sessionId).hasRecordedItem(itemId)
  }
}

export function optionalBackgroundCompaction(backgroundCompaction?: () => boolean): {
  backgroundCompaction?: () => boolean
} {
  return backgroundCompaction ? { backgroundCompaction } : {}
}

export function createCodexAdapter(
  context: StructuredAgentAdapterContext
): StructuredAgentRuntimeAdapter {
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
