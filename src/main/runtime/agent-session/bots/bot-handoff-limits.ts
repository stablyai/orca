import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../orca-runtime'

// A cancelled switch needn't start another turn. Reconnect open handoffs on host install.
export function watchBotHandoffLimits(runtime: OrcaRuntimeService, db: OrchestrationDb) {
  let stop: (() => void) | undefined
  const follow = () => {
    stop?.()
    const host = getStructuredAgentSessionHost()
    if (!host?.usageLimitContinue) {
      return
    }
    const changed = (only?: string) => {
      const questions = runtime.parts.bots.questionReconciler
      if (only) {
        questions?.chatObserved(only, false)
      } else {
        questions?.decideAll()
      }
      void import('../../rpc/methods/orchestration/messaging/bot-request-outcome')
        .then(({ recheckBotHandoffs }) => recheckBotHandoffs(runtime, db, only))
        .catch((error: unknown) => console.warn('[bots] could not check a held handoff', error))
    }
    stop = host.usageLimitContinue.onDispositionChange(changed)
    changed()
  }
  follow()
  const unregister = onStructuredAgentSessionHostChanged(follow)
  return () => {
    unregister()
    stop?.()
  }
}
