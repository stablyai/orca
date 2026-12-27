import { isLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentSessionHost } from './structured-agent-session-host'

type AccountSwitchHost = Pick<
  StructuredAgentSessionHost,
  'loadedSessionIds' | 'releaseOffAccount'
> &
  Partial<Pick<StructuredAgentSessionHost, 'startingSessionIds'>> & {
    reads: Pick<StructuredAgentSessionHost['reads'], 'sessionAgent' | 'childAccountHome'> &
      Partial<Pick<StructuredAgentSessionHost['reads'], 'agentRunning'>>
  }

/** A running agent keeps the account it launched with, so after an account switch each idle chat of
 *  `agent` whose agent runs on another account than the committed selection stops; its next turn
 *  resumes the conversation on the selected account. Each check runs under the chat's own
 *  serialization against its current agent and selection, so a chat mid-turn or owed work (a lead's
 *  wake-up for a finished background task included) keeps its agent. */
export async function releaseIdleChatsOnOtherAccount(
  host: AccountSwitchHost | null,
  agent: string,
  /** False once the selection this switch saved is pending again or replaced: its later run decides. */
  committed: () => boolean,
  /** Optional home-path filter so reauthentication of one account only releases chats on that home. */
  matchesHome?: (homePath: string) => boolean
): Promise<void> {
  if (!host) {
    return
  }
  const starting = new Set(host.startingSessionIds?.() ?? [])
  const sessionIds = [...new Set([...host.loadedSessionIds(), ...starting])]
  await Promise.all(
    sessionIds.map(async (id) => {
      // Any running or starting child: one whose agent keeps a single home reports no home of its own.
      const home = host.reads.childAccountHome(id, true)
      const running = starting.has(id) || (host.reads.agentRunning?.(id) ?? Boolean(home))
      if (host.reads.sessionAgent(id) !== agent || !running) {
        return
      }
      if (matchesHome) {
        if (home) {
          if (!isLegacyAgentSessionAccountHome(home) || !matchesHome(home.path)) {
            return
          }
        } else if (!starting.has(id)) {
          return
        }
      }
      const releaseCommitted = matchesHome
        ? () => {
            if (!committed()) {
              return false
            }
            const currentHome = host.reads.childAccountHome(id, true)
            return (
              !currentHome ||
              (isLegacyAgentSessionAccountHome(currentHome) && matchesHome(currentHome.path))
            )
          }
        : committed
      await host.releaseOffAccount(id, releaseCommitted).catch((error: unknown) => {
        console.warn('[structured-agent-session] an idle chat kept the previous account:', error)
      })
    })
  )
}
