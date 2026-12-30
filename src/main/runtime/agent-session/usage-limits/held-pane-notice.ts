import { randomUUID } from 'node:crypto'
import type { AgentHeldForUnsentTextEvent } from '#shared/agent-accounts/usage-limited-switch'
import type { AgentUsageLimitsDeps } from '../agent-usage-limits-contract'

/** Tells the terminal's window and the paired clients that it stayed on its account. */
export function tellPaneHeld(
  { window, events }: Pick<AgentUsageLimitsDeps, 'window' | 'events'>,
  ptyId: string,
  held: AgentHeldForUnsentTextEvent
): void {
  window.notifier?.agentHeldForUnsentText(ptyId, held)
  events.emitClientEvent({
    type: 'agentHeldForUnsentText',
    noticeId: randomUUID(),
    ...held
  })
}
