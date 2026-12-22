import type { HandlerContext } from '../../dispatch/dispatch'
import { getOptionalStringFlag } from '../../arguments/flags'
import { RuntimeClientError } from '../../runtime/connection/types'
import { hasStructuredSessionMarker } from '../../../shared/agent-launch/environment/structured-session-marker'
import { isBackgroundWakeSender } from '../../../shared/orchestration/mailbox/background-wake-sender'
import {
  automationSenderRefusal,
  isAutomationSender
} from '../../../shared/orchestration/mailbox/automation-sender'
import {
  resolveOrchestrationTerminalHandle,
  structuredSessionRefusal
} from '../identity/terminal-identity'

/** Who `orchestration send` speaks as. A process with no terminal names itself `automation:<id>`: it names
 *  no pane, so none is inferred or attested, and the mail it may send is limited to a status to a bot. */
export async function resolveSendSender(
  { flags, client, cwd }: Pick<HandlerContext, 'flags' | 'client' | 'cwd'>,
  mail: { to: string | undefined; type: string | undefined }
): Promise<{ from: string | undefined; automationSender: boolean }> {
  const declared = getOptionalStringFlag(flags, 'from')?.trim()
  if (isAutomationSender(declared)) {
    // A structured chat is still a chat, including old children without an injected session ID.
    if (hasStructuredSessionMarker()) {
      throw structuredSessionRefusal('from')
    }
    const refusal = automationSenderRefusal({
      from: declared,
      ...mail,
      interrupt: flags.has('interrupt'),
      // Present at all, even empty, so an empty value cannot slip through as a local send.
      on: flags.has('on') ? '' : undefined,
      onClient: flags.has('on-client') ? '' : undefined
    })
    if (refusal) {
      throw new RuntimeClientError('invalid_argument', refusal)
    }
    return { from: declared, automationSender: true }
  }
  // A background job's wake keeps its sender name; the host still binds the session it runs as.
  if (isBackgroundWakeSender(declared)) {
    return { from: declared, automationSender: false }
  }
  try {
    return {
      from: await resolveOrchestrationTerminalHandle(flags, cwd, client, 'from'),
      automationSender: false
    }
  } catch (err) {
    // A status to a bot is what a terminal-less process can still send; name that way out.
    if (
      !hasStructuredSessionMarker() &&
      err instanceof RuntimeClientError &&
      err.code === 'no_active_sender_terminal' &&
      mail.to?.toLowerCase().startsWith('bot:') &&
      (mail.type ?? 'status') === 'status'
    ) {
      throw new RuntimeClientError(
        err.code,
        `${err.message} If this process has no terminal (an automation precheck, a systemd unit, a detached ` +
          'job), pass --from automation:<id> to send this status under that name.'
      )
    }
    throw err
  }
}
