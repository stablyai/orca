import { selectedSavedAccount } from '../../providers/accounts/selected-saved-account'
import type { ChatHostRuntime } from '../../runtime/session-tabs/chat/structured-chat-host-contract'
import type { RuntimeHostPart } from '../../runtime/construction/runtime-host-part'
import { readStructuredJournal } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { requireStructuredHost } from '../chats/bot-chat-session'
import type { LookUsageLimit } from './bot-background-run-history'

export function botBackgroundUsageLimit(
  runtime: ChatHostRuntime & { parts: { host: Pick<RuntimeHostPart, 'requireStore'> } }
): {
  usageLimitOf: (sessionId: string) => Promise<LookUsageLimit | null>
  selectedAccount: (agent: string) => string | undefined
} {
  return {
    usageLimitOf: async (sessionId) => {
      const host = await requireStructuredHost(runtime)
      const cut = await readStructuredJournal(host, sessionId, (reads) => reads.usageLimitCut())
      if (!cut) {
        return null
      }
      // The saved account the cut's launch ran on, when its record still names that launch.
      const launched = host.deps.store.getRecord(sessionId)?.launchedAccount
      const accountId = launched?.fence === cut.fence ? launched?.accountId : undefined
      return {
        ...(cut.resetsAt === undefined ? {} : { resetsAt: cut.resetsAt }),
        ...(accountId ? { accountId } : {})
      }
    },
    selectedAccount: (agent) =>
      selectedSavedAccount(
        agent,
        runtime.parts.host.requireStore().getSettings().antigravityChatAuth
      )
  }
}
