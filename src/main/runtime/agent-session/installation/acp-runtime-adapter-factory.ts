import { AcpAtRestCommandCatalog } from '../../../acp/discovery/acp-at-rest-commands'
import { acpListsCommandsAtRest } from '../../../acp/discovery/acp-model-discovery-policy'
import type { AcpLaunchSpec } from '../../../acp/launch/acp-launch-contract'
import { acpStructuredLaunchPart } from '../../../acp/launch/acp-structured-launch-resolution'
import { createAcpAgentConnection } from '../../../acp/process/acp-agent-connection'
import { acpStructuredAgentDefinition } from '../../../acp/session/acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from '../../../acp/session/acp-structured-session-adapter'
import { withCursorAcpWorkspaceTrust } from '../../../cursor/cursor-acp-workspace-trust'
import { resolveNativeChatVisualsSkillLocation } from '../../../native-chat/conversation-files/native-chat-visuals-skill-location'
import { createOpenCodeAcpConnection } from '../../../opencode/acp/opencode-acp-connection'
import {
  composeStructuredLaunch,
  composeStructuredLaunchRead,
  structuredAgentLaunchSources
} from '../launch/structured-agent-launch-composition'
import { freshCatalogListsModel } from '../model-catalog/fresh-model-listing'
import { acpConversationTitleSyncDeps } from '../naming/claude-user-rename'
import {
  optionalBackgroundCompaction,
  savedProviderTurns
} from './structured-agent-at-rest-discovery'
import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeAdapter
} from './structured-agent-runtime-registration-types'

/** A throwaway session in the chat's folder reports the commands that chat gets. */
function acpAtRestCommandCatalog(
  spec: AcpLaunchSpec,
  context: StructuredAgentAdapterContext
): { atRestCommands: AcpAtRestCommandCatalog } | Record<never, never> {
  if (!acpListsCommandsAtRest(spec.modelDiscovery)) {
    return {}
  }
  const { deps } = context
  return {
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
}

export function createAcpAdapter(
  spec: AcpLaunchSpec,
  context: StructuredAgentAdapterContext
): StructuredAgentRuntimeAdapter {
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
