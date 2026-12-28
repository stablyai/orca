import { ZcodeAtRestCommands } from '../../../zcode/structured/catalog/zcode-at-rest-commands'
import { ZCODE_STRUCTURED_AGENT } from '../../../zcode/structured/launch/zcode-structured-agent-definition'
import {
  zcodeStructuredLaunchPart,
  type ZcodeStructuredResolvedLaunch
} from '../../../zcode/structured/launch/zcode-structured-launch-resolution'
import { ZcodeStructuredSessionAdapter } from '../../../zcode/structured/session-lifecycle/zcode-structured-session-adapter'
import {
  composeStructuredLaunch,
  structuredAgentLaunchSources
} from '../launch/structured-agent-launch-composition'
import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeAdapter,
  StructuredAgentRuntimeRegistration
} from './structured-agent-runtime-registration-types'
import { ZCODE_RUNTIME_METADATA } from './zcode-runtime-metadata'

function createZcodeAdapter(context: StructuredAgentAdapterContext): StructuredAgentRuntimeAdapter {
  const { deps, followUps, host } = context
  return new ZcodeStructuredSessionAdapter({
    resolveLaunch: composeStructuredLaunch<ZcodeStructuredResolvedLaunch>(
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
