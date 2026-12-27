import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeAdapter,
  StructuredAgentRuntimeRegistration
} from '../../runtime/agent-session/installation/structured-agent-runtime-registration-types'
import {
  composeStructuredLaunch,
  structuredAgentLaunchSources
} from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { ZcodeAtRestCommands } from './catalog/zcode-at-rest-commands'
import { ZCODE_STRUCTURED_AGENT } from './launch/zcode-structured-agent-definition'
import { zcodeStructuredLaunchPart } from './launch/zcode-structured-launch-resolution'
import { ZcodeStructuredSessionAdapter } from './session-lifecycle/zcode-structured-session-adapter'
import { ZCODE_RUNTIME_METADATA } from './zcode-runtime-metadata'

function createZcodeAdapter(context: StructuredAgentAdapterContext): StructuredAgentRuntimeAdapter {
  const { deps, followUps, host } = context
  return new ZcodeStructuredSessionAdapter({
    resolveLaunch: composeStructuredLaunch(
      ZCODE_STRUCTURED_AGENT,
      structuredAgentLaunchSources(context),
      zcodeStructuredLaunchPart()
    ),
    resolveWorkspacePath: deps.resolveWorkspacePath,
    resolveEnvironment: () => context.environment.resolveAgentEnvironment('zcode'),
    ...(deps.resolveAgentCommandSettings
      ? { resolveCommandSettings: deps.resolveAgentCommandSettings }
      : {}),
    atRestCommands: new ZcodeAtRestCommands(),
    onLifecycle: context.deliverLifecycle,
    onChildWorkEvidence: (sessionId, evidence, producer) =>
      host()?.publishChildWorkEvidence(sessionId, evidence, producer),
    onDispatchSettledLate: followUps.onDispatchSettledLate,
    ...(deps.readProcessStartTime ? { readProcessStartTime: deps.readProcessStartTime } : {}),
    logger: deps.logger
  })
}

export const ZCODE_RUNTIME_REGISTRATION: StructuredAgentRuntimeRegistration = Object.assign(
  ZCODE_RUNTIME_METADATA,
  { createAdapter: createZcodeAdapter }
)
