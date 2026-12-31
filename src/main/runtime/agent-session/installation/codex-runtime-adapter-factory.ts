import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { withSupportedCodexCli } from '../../../codex/structured/launch/codex-cli-installation-error'
import { codexStructuredLaunchPart } from '../../../codex/structured/launch/codex-structured-launch-resolution'
import { CodexStructuredSessionAdapter } from '../../../codex/structured/session-lifecycle/codex-structured-session-adapter'
import { createCodexAtRestSkillCatalog } from '../../../codex/structured/catalog/codex-at-rest-skills-probe'
import { CODEX_STRUCTURED_AGENT } from '../../../codex/structured/launch/codex-structured-agent-definition'
import { codexSkillRoots } from '../../../codex/structured/launch/codex-structured-skill-roots'
import { agentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import {
  composeStructuredLaunch,
  structuredAgentLaunchSources
} from '../launch/structured-agent-launch-composition'
import {
  linkedSkills,
  optionalBackgroundCompaction,
  savedProviderTurns,
  visualsSkill,
  type AtRestDiscoveryDeps
} from './structured-agent-at-rest-discovery'
import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeAdapter
} from './structured-agent-runtime-registration-types'

/** Codex's skill roots for a resting chat. A bot with no linked projects passes no linked root, so
 *  it shares the probe of chats without one; a link change retires its menu. */
function codexAtRestSkillRoots(deps: AtRestDiscoveryDeps) {
  return async (record: AgentSessionRecord): Promise<string[]> => {
    const [linked, visuals] = await Promise.all([
      linkedSkills(deps, record),
      visualsSkill(deps, record)
    ])
    return codexSkillRoots({
      ...(visuals ? { visualsSkillsRoot: visuals.skillsRoot } : {}),
      ...(linked.root && linked.projects.length > 0
        ? { linkedSkillsRoot: linked.root.skillsRoot }
        : {})
    })
  }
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
