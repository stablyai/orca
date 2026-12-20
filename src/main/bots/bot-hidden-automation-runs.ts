// Identifies automation run chats configured with `runsIn: 'hidden'` so they stay out of the bot's
// chat list and sidebar tree while still executing normally (#46357).

import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { createCanonicalOrcaSessionResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { AgentSessionRecordReader } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export function hiddenBotAutomationSessionIds(
  automations: readonly Pick<Automation, 'id' | 'bot'>[],
  runs: readonly Pick<AutomationRun, 'automationId' | 'chatSessionId' | 'ownsRunChat'>[],
  rootOf: (sessionId: string) => string = (id) => id
): Set<string> {
  const hiddenIds = new Set(
    automations.filter((automation) => automation.bot?.runsIn === 'hidden').map((a) => a.id)
  )
  const sessions = new Set<string>()
  if (hiddenIds.size === 0) {
    return sessions
  }
  for (const run of runs) {
    // Never hide a pre-existing or reused thread-owner conversation that the run did not create.
    if (run.chatSessionId && run.ownsRunChat !== false && hiddenIds.has(run.automationId)) {
      sessions.add(run.chatSessionId)
      sessions.add(rootOf(run.chatSessionId))
    }
  }
  return sessions
}

export function readHiddenBotAutomationSessions(
  runtime: Pick<OrcaRuntimeService, 'listAutomations' | 'listAutomationRuns'>,
  store: AgentSessionRecordReader | null
): Set<string> | undefined {
  if (!runtime.listAutomations || !runtime.listAutomationRuns) {
    return undefined
  }
  try {
    const hidden = runtime.listAutomations().filter((entry) => entry.bot?.runsIn === 'hidden')
    if (hidden.length === 0) {
      return undefined
    }
    const runs = hidden.flatMap((entry) => runtime.listAutomationRuns(entry.id))
    const root = store ? createCanonicalOrcaSessionResolver(store) : (id: string) => id
    return hiddenBotAutomationSessionIds(hidden, runs, (id) =>
      isOrcaSessionId(id) ? root(id) : id
    )
  } catch {
    return undefined
  }
}
