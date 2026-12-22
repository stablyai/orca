import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeAdapter
} from '../../../runtime/agent-session/installation/structured-agent-runtime-registration-types'
import {
  composeStructuredLaunch,
  structuredAgentLaunchSources
} from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import { ZcodeStructuredSessionAdapter } from './zcode-structured-session-adapter'
import { zcodeStructuredLaunchPart } from '../launch/zcode-structured-launch-resolution'
import { ZCODE_STRUCTURED_AGENT } from '../launch/zcode-structured-agent-definition'

export function createZcodeAdapter(
  context: StructuredAgentAdapterContext
): StructuredAgentRuntimeAdapter {
  const { deps } = context
  return new ZcodeStructuredSessionAdapter({
    resolveLaunch: composeStructuredLaunch(
      ZCODE_STRUCTURED_AGENT,
      structuredAgentLaunchSources(context),
      zcodeStructuredLaunchPart({
        resolveLaunchArgs: () => deps.resolveLaunchArgs('zcode')
      })
    ),
    logger: deps.logger,
    onEvent: (event) => {
      // The lifecycle arms carry the fence; the translator's plain `ended` is diagnostics only.
      if ('fence' in event) {
        context.deliverLifecycle(event)
      }
    },
    onDispatchSettledLate: (settlement) => context.followUps.onDispatchSettledLate(settlement)
  })
}
