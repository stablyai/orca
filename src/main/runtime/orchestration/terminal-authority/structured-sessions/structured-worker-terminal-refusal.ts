/** Redirect live structured handles to their equivalent operation rather than falsely reporting terminal_handle_stale.
 * terminal.show must not invent PTY/leaf/runtime ids that make read-only identity look writable. */

import { MAIL_EXAMPLE_NOTE } from '../../../../../shared/orchestration/mailbox/agent-status-rule'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { resolveStructuredWorkerAuthority } from './structured-worker-authority'
import { parseOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'

const TERMINAL_HANDLE_STALE = 'terminal_handle_stale'
const AGENT_SESSION_HAS_NO_TERMINAL = 'terminal_unsupported_for_agent_session'

export function structuredWorkerTerminalRefusal(
  handle: string,
  db: OrchestrationDb | null | undefined
): Error {
  if (resolveStructuredWorkerAuthority(handle, db)) {
    return agentSessionRefusal(
      `${handle} is a chat worker, not a terminal, so it takes no typed input. ` +
        `Send it work with \`orca orchestration send --to ${handle} --subject '<topic>' --body '<message>'\` ${MAIL_EXAMPLE_NOTE}, ` +
        'read its recent output with `orca orchestration worker-read --dispatch <dispatch_id>` (or `orca terminal read`), ' +
        'and open it from its chat tab.'
    )
  }
  // An agent's address never names a terminal, live or not.
  if (parseOrcaSessionAddress(handle)) {
    return agentSessionRefusal(
      `${handle} names an agent, not a terminal, so terminal commands cannot address it. ` +
        `\`orca agent show ${handle}\` lists the handle of a terminal agent whose terminal is open. ` +
        `Message a chat with \`orca orchestration send --to ${handle} --subject '<topic>' --body '<message>'\` ${MAIL_EXAMPLE_NOTE}.`
    )
  }
  return new Error(TERMINAL_HANDLE_STALE)
}

function agentSessionRefusal(message: string): Error {
  return Object.assign(new Error(message), { code: AGENT_SESSION_HAS_NO_TERMINAL })
}
