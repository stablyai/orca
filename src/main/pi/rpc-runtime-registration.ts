import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeAdapter,
  StructuredAgentRuntimeRegistration
} from '../runtime/agent-session/installation/structured-agent-runtime-registration-types'
import {
  composeStructuredLaunch,
  structuredAgentLaunchSources
} from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { PI_RPC_AGENT } from './rpc-agent-definition'
import { PiAtRestCommandCatalog } from './rpc/options/rpc-at-rest-commands'
import { piRpcLaunchPart } from './rpc/launch/rpc-launch-resolution'
import { PiRpcSessionAdapter } from './rpc/rpc-session-adapter'
import { registerPiRelayAgent } from './rpc/relay/pi-relay-markers'
import { PI_RPC_RUNTIME_METADATA } from './rpc-runtime-metadata'

registerPiRelayAgent()

function createPiRpcAdapter(context: StructuredAgentAdapterContext): StructuredAgentRuntimeAdapter {
  const { deps } = context
  return new PiRpcSessionAdapter({
    resolveLaunch:
      deps.resolvePiLaunch ??
      composeStructuredLaunch(
        PI_RPC_AGENT,
        structuredAgentLaunchSources(context),
        piRpcLaunchPart({
          sessionPredictions: () =>
            deps.sidecarPromptSuggestions?.isEnabled() === true &&
            deps.sidecarPromptSuggestions.getSettings().nativeChatPredictionPolicy?.currentAgent !==
              false,
          logger: deps.logger,
          dataDirectory: deps.stateDirectory,
          extensionPolicy: deps.piExtensionPolicy
        })
      ),
    ...(deps.openPiConnection ? { openConnection: deps.openPiConnection } : {}),
    ...(deps.readProcessStartTime ? { readProcessStartTime: deps.readProcessStartTime } : {}),
    managedExtensionsEnabled: () => deps.piExtensionPolicy?.().managed === true,
    ...(deps.nativeChatBackgroundCompaction
      ? {
          backgroundCompaction: deps.nativeChatBackgroundCompaction,
          copyUnsupportedModels: new Set<string>()
        }
      : {}),
    keptWork: async (sessionId) => {
      const work = await context.host()?.currentWork(sessionId)
      const turn = work?.activeTurn()
      const body = turn ? readAgentJournalTurn(turn.item.body) : null
      return {
        turnId: turn?.turnId ?? null,
        turnItemId: turn?.item.itemId ?? null,
        userItemId: body?.userItemId ?? turn?.item.itemId ?? null,
        startedAt: body?.startedAt ?? null
      }
    },
    atRestCommands: new PiAtRestCommandCatalog({
      resolveWorkspacePath: deps.resolveWorkspacePath,
      resolveEnvironment: () => context.environment.resolveAgentEnvironment('pi'),
      refreshEnvironmentAfterMiss: context.environment.refreshAfterMissingProgram,
      ...(deps.resolveAgentCommandSettings
        ? { resolveCommandSettings: deps.resolveAgentCommandSettings }
        : {}),
      ...(deps.resolveSessionOwnSkills ? { resolveOwnSkills: deps.resolveSessionOwnSkills } : {}),
      ...(deps.prepareSessionLinkedSkills
        ? { resolveLinkedSkills: deps.prepareSessionLinkedSkills }
        : {})
    }),
    onLifecycle: context.deliverLifecycle,
    onChildWorkEvidence: (sessionId, evidence, producer) =>
      context.host()?.publishChildWorkEvidence(sessionId, evidence, producer),
    onSettled: ({ sessionId, clientMessageId, outcome }) => {
      if (outcome.state === 'admitted') {
        return
      }
      context.followUps.onDispatchSettledLate({
        sessionId,
        clientMessageId,
        ...(outcome.state === 'accepted'
          ? {
              providerIdentity: outcome.providerIdentity,
              ...(outcome.answeredInTurn ? { answeredInTurn: outcome.answeredInTurn } : {})
            }
          : outcome)
      })
    },
    persistResumePoint: async ({ sessionId, fence, handle }) => {
      await context.store.updateRecord(sessionId, {
        kind: 'resume-point',
        args: { fence, handle, now: Date.now() }
      })
    },
    logger: deps.logger
  })
}

export const PI_RPC_RUNTIME_REGISTRATION: StructuredAgentRuntimeRegistration = Object.assign(
  PI_RPC_RUNTIME_METADATA,
  { createAdapter: createPiRpcAdapter }
)
