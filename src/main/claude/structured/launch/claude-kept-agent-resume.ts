import { isAgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'

/** Whether the launch resumes its transcript from `launchHome`. Beside a kept agent, history that
 *  home cannot read does not block the reattach, since the agent runs on its own account: when the
 *  kept home holds the transcript, the launch resumes, and the refusal answers only a fresh spawn,
 *  if the reattach finds the agent gone. */
export async function claudeResumesBesideKeptAgent(
  resumes: (claudeConfigDir: string) => Promise<boolean>,
  launchHome: string,
  keptHome: string | undefined,
  /** Set when the pin already failed, so a fresh spawn is refused anyway: what the launch resumes
   *  when the lookup throws. That spawn's history check then never blocks the reattach or
   *  replaces the pin's refusal. */
  resumesAfterFailedPin?: boolean
): Promise<{ resumesTranscript: boolean; freshSpawnRefusal?: Error }> {
  try {
    return { resumesTranscript: await resumes(launchHome) }
  } catch (error) {
    if (resumesAfterFailedPin !== undefined) {
      return { resumesTranscript: resumesAfterFailedPin }
    }
    const historyElsewhere =
      isAgentSessionPreSpawnError(error) && error.reason === 'historyInOtherAccount'
    if (
      !historyElsewhere ||
      !keptHome ||
      keptHome === launchHome ||
      !(await resumes(keptHome).catch(() => false))
    ) {
      throw error
    }
    return { resumesTranscript: true, freshSpawnRefusal: error }
  }
}

/** The account a fresh spawn runs on. Beside a kept agent, a pinned account that cannot be
 *  prepared (signed out or removed) does not block the reattach: the launch carries the kept
 *  agent's account, and the refusal answers only a fresh spawn, if the reattach finds it gone. */
export async function claudeAccountBesideKeptAgent(
  prepare: () => Promise<ClaudeAccountRecipe>,
  kept: ClaudeAccountRecipe | null,
  pinnedAccountId: string | null | undefined
): Promise<{ accountRecipe: ClaudeAccountRecipe; freshSpawnRefusal?: Error }> {
  try {
    return { accountRecipe: await prepare() }
  } catch (error) {
    if (!kept || !pinnedAccountId) {
      throw error
    }
    const refusal = error instanceof Error ? error : new Error(String(error))
    return { accountRecipe: kept, freshSpawnRefusal: refusal }
  }
}
