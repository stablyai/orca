// Runtime registration wiring MuseMspSessionAdapter into Orca's structured-agent host.

import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeAdapter,
  StructuredAgentRuntimeRegistration
} from '../runtime/agent-session/installation/structured-agent-runtime-registration-types'
import {
  composeStructuredLaunch,
  structuredAgentLaunchSources
} from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { MuseMspAtRestCommandCatalog } from './msp/msp-model-catalog'
import { museMspLaunchPart } from './msp/msp-launch'
import { MuseMspSessionAdapter } from './msp/msp-session-adapter'
import { MUSE_MSP_AGENT } from './muse-msp-agent-definition'
import { MUSE_MSP_RUNTIME_METADATA } from './muse-msp-runtime-metadata'

function createMuseMspAdapter(
  context: StructuredAgentAdapterContext
): StructuredAgentRuntimeAdapter {
  const { deps } = context
  return new MuseMspSessionAdapter({
    resolveLaunch: composeStructuredLaunch(
      MUSE_MSP_AGENT,
      structuredAgentLaunchSources(context),
      museMspLaunchPart()
    ),
    resolveEnvironment: () => context.environment.resolveAgentEnvironment('muse'),
    ...(deps.resolveAgentCommandSettings
      ? { resolveCommandSettings: deps.resolveAgentCommandSettings }
      : {}),
    refreshEnvironmentAfterMiss: context.environment.refreshAfterMissingProgram,
    ...(deps.readProcessStartTime ? { readProcessStartTime: deps.readProcessStartTime } : {}),
    atRestCommands: new MuseMspAtRestCommandCatalog({
      resolveWorkspacePath: deps.resolveWorkspacePath,
      resolveEnvironment: () => context.environment.resolveAgentEnvironment('muse'),
      refreshEnvironmentAfterMiss: context.environment.refreshAfterMissingProgram,
      ...(deps.resolveAgentCommandSettings
        ? { resolveCommandSettings: deps.resolveAgentCommandSettings }
        : {})
    }),
    onLifecycle: context.deliverLifecycle,
    onChildWorkEvidence: (sessionId, evidence, producer) =>
      context.host()?.publishChildWorkEvidence(sessionId, [evidence], producer),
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

export const MUSE_MSP_RUNTIME_REGISTRATION: StructuredAgentRuntimeRegistration = Object.assign(
  MUSE_MSP_RUNTIME_METADATA,
  { createAdapter: createMuseMspAdapter }
)
