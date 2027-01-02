import { assertLegacyAiVaultResumeCommandAllowed } from '../../../ai-vault/structured-sessions/structured-session-ownership'
import {
  ensurePersistedStructuredAgentSessionHostUnlessRefused,
  tryEnsureStructuredAgentSessionHostForResume
} from '../../agent-session/installation/structured-agent-session-host-refusal'

const OWNERSHIP_REFUSALS = new Set(['agent_session_conflict', 'agent_session_ownership_unknown'])

/** Whether a terminal may resume the conversation `command` names: one a chat's structured host still owns is
 *  refused before the pane is stopped; a host that fails for another reason does not block the restart. */
export function structuredResumeAllowed(
  command: string | undefined,
  host: { ensureStructuredAgentSessionHost(): Promise<unknown> }
): Promise<boolean> {
  return command
    ? assertLegacyAiVaultResumeCommandAllowed(command, () =>
        tryEnsureStructuredAgentSessionHostForResume(() =>
          ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
            host.ensureStructuredAgentSessionHost()
          )
        )
      ).then(
        () => true,
        (error: unknown) => !(error instanceof Error && OWNERSHIP_REFUSALS.has(error.message))
      )
    : Promise.resolve(true)
}

/** A chat's own resume names its conversation directly, past the terminal input checks. */
export function chatResumeAllowed(
  session: { keepLaunchModel?: boolean },
  command: string | undefined,
  host: { ensureStructuredAgentSessionHost(): Promise<unknown> }
): Promise<boolean> {
  return session.keepLaunchModel ? structuredResumeAllowed(command, host) : Promise.resolve(true)
}
