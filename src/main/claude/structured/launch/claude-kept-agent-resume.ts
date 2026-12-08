import { isAgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'

/** Whether the launch resumes its transcript from `launchHome`. Beside a kept agent, history that
 *  home cannot read does not block the reattach, since the agent runs on its own account: when the
 *  kept home holds the transcript, the launch resumes, and the refusal answers only a fresh spawn,
 *  if the reattach finds the agent gone. */
export async function claudeResumesBesideKeptAgent(
  resumes: (claudeConfigDir: string) => Promise<boolean>,
  launchHome: string,
  keptHome: string | undefined
): Promise<{ resumesTranscript: boolean; freshSpawnRefusal?: Error }> {
  try {
    return { resumesTranscript: await resumes(launchHome) }
  } catch (error) {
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
