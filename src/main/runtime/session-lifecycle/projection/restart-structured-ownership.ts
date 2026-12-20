import { assertLegacyAiVaultResumeCommandAllowed } from '../../../ai-vault/structured-sessions/structured-session-ownership'

/** Whether a terminal may resume the conversation `command` names: one a chat's structured host still owns is
 *  refused here as on any other terminal input, before the pane is stopped. */
export function structuredResumeAllowed(
  command: string | undefined,
  host: { ensureStructuredAgentSessionHost(): Promise<unknown> }
): Promise<boolean> {
  return command
    ? assertLegacyAiVaultResumeCommandAllowed(command, async () => {
        await host.ensureStructuredAgentSessionHost()
      }).then(
        () => true,
        () => false
      )
    : Promise.resolve(true)
}
