import type { AgentSessionHandoverContext } from '../host/structured-agent-session-host-types'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { isPromptCommand } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import {
  buildStructuredAgentSessionProviderHandoffText,
  hasProviderHandoffBeenConsumed
} from '../operations/structured-agent-session-provider-handoff'

export async function readHandoverProviderContext(
  ctx: AgentSessionHandoverContext,
  clientMessageId: string,
  body: AgentJournalMessageItem
): Promise<{ pending: boolean; text: string | null }> {
  const rec = ctx.record?.()
  let pending = rec?.providerHandoff?.contextRequired === true && !isPromptCommand(body)
  if (
    pending &&
    rec?.providerSwitchedAtFence !== undefined &&
    (await hasProviderHandoffBeenConsumed(
      ctx.journal,
      rec.providerSwitchedAtFence,
      clientMessageId,
      ctx.fence
    ))
  ) {
    await ctx.clearProviderHandoff?.()
    pending = false
  }
  return {
    pending,
    text: pending
      ? await buildStructuredAgentSessionProviderHandoffText(
          ctx.journal,
          clientMessageId,
          ctx.fence
        )
      : null
  }
}
