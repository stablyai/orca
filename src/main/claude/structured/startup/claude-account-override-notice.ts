// The notice a chat gets when Claude signed in with an environment credential, not its saved account.

import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalStatusItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-turn-notice'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeAccountOverrideText } from '../../../claude-accounts/runtime-auth/claude-account-override'
import { keptClaudeAgentRelay } from '../../relay/claude-kept-agent-connection'
import type { ClaudeSession } from '../claude-structured-session-state'
import type { ClaudeJournalTranslatorDeps } from '../journal/claude-journal-translator-contract'
import { claudeReportedEnvCredential, claudeRoutesElsewhere } from './claude-external-auth'
import type { ClaudeInitializeFacts } from './claude-structured-session-startup'

export type ClaudeAccountOverrideNotice = { id: string; body: AgentJournalStatusItem }

export function claudeAccountOverrideNotice(
  session: Pick<ClaudeSession, 'connection' | 'initialization'>,
  facts: Pick<ClaudeInitializeFacts, 'initialization' | 'init' | 'settingsAuthSnapshot'>,
  settings: unknown
): ClaudeAccountOverrideNotice | null {
  const recipe = session.initialization.accountRecipe
  const credential = claudeReportedEnvCredential(facts.initialization, facts.init)
  if (
    recipe?.route !== 'managed' ||
    !credential ||
    // A kept agent was told at its own start, and this launch's account need not be its account.
    keptClaudeAgentRelay(session.connection) ||
    // A gateway or cloud provider needs its own credential; the saved account never applied.
    claudeRoutesElsewhere({
      launch: session.initialization.launchExternalAuth,
      initialization: facts.initialization,
      settings,
      settingsSnapshot: facts.settingsAuthSnapshot
    })
  ) {
    return null
  }
  const email = getClaudeProfileRouter()?.savedAccount(recipe.accountId)?.email
  return email
    ? {
        // Stable per chat, so a later start on the same account and credential adds no second row.
        id: `account-overridden:claude:${credential}:${email}`,
        body: {
          kind: 'status',
          tone: 'notice',
          presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
          text: claudeAccountOverrideText(credential, email)
        }
      }
    : null
}

/** Written with the first turn, so a chat nobody has used yet stays empty. */
export function journalClaudeAccountOverride(
  deps: Pick<ClaudeJournalTranslatorDeps, 'sink' | 'takeAccountOverrideNotice'>
): void {
  const notice = deps.takeAccountOverrideNotice?.()
  if (!notice) {
    return
  }
  deps.sink.appendItem({ provider: 'orca', clientMessageId: notice.id }, notice.body, {
    turnScope: AGENT_JOURNAL_THREAD_SCOPE
  })
  deps.sink.publish()
}
