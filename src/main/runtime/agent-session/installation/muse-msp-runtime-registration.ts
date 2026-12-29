// Runtime registration wiring MuseMspSessionAdapter into Orca's structured-agent host.

import { MuseMspAtRestCommandCatalog } from '../../../muse/msp/msp-model-catalog'
import { museMspLaunchPart } from '../../../muse/msp/msp-launch'
import { MuseMspSessionAdapter } from '../../../muse/msp/msp-session-adapter'
import { MUSE_MSP_AGENT } from '../../../muse/muse-msp-agent-definition'
import { journalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads'
import {
  composeStructuredLaunch,
  structuredAgentLaunchSources
} from '../launch/structured-agent-launch-composition'
import { MUSE_MSP_RUNTIME_METADATA } from './muse-msp-runtime-metadata'
import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeAdapter,
  StructuredAgentRuntimeRegistration
} from './structured-agent-runtime-registration-types'

function createMuseMspAdapter(
  context: StructuredAgentAdapterContext
): StructuredAgentRuntimeAdapter {
  const { deps } = context
  return new MuseMspSessionAdapter({
    resolveLaunch: composeStructuredLaunch(
      MUSE_MSP_AGENT,
      structuredAgentLaunchSources(context),
      museMspLaunchPart({
        savedSession: {
          hasProviderTurn: (sessionId, nativeId, sinceFence) =>
            journalSqlReads(context.journalDatabase.readers, sessionId).hasProviderTurn(
              nativeId,
              sinceFence
            )
        }
      })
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
    onWorkCleared: (sessionId) => context.host()?.publishChildWorkEvidence(sessionId, []),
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
