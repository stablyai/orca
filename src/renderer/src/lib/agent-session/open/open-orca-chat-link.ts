import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { isRuntimeCompatBlockError } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { parseOrcaChatLink, type OrcaChatLink } from '#shared/native-chat/links/orca-chat-link'
import {
  openDesktopStructuredSession,
  structuredSessionOpenFeedback
} from './activate-ai-vault-structured-session'
import { defaultDeps } from './open-existing-structured-session'
import { focusTerminal, showLookupFailure } from './open-located-agent-message-sender'
import { targetChatMail } from './bot-link-item-target'
import { watchChatOpenIntent } from './chat-open-intent'
import { orcaChatLinkEnvironment, orcaChatLinkHost } from './orca-chat-link-host'
import { pairedServerTerminalFeedback, terminalEnvironmentId } from './paired-server-open'

// Repeated clicks replace the notice.
const NOTICE = { id: 'orca-chat-link' }

/** Opens the chat or worker a link names: on the host it names, else on `host`, where it is shown.
 *  The link and its words are untrusted: the target is read again here, the words never reach a
 *  notice, and the open only shows what exists, never resuming a worker Orca closed. */
export async function openOrcaChatLink(text: string, host: RuntimeClientTarget): Promise<void> {
  const link = parseOrcaChatLink(text)
  if (!link) {
    return
  }
  const linkHost = link.host
  const resolveHost = linkHost
    ? () => orcaChatLinkHost(linkHost)
    : host.kind === 'environment'
      ? () => orcaChatLinkEnvironment(host.environmentId)
      : undefined
  if (!resolveHost) {
    return openOn(link, host, () => openOrcaChatLink(text, host))
  }
  // The host may still be connecting: a later open, or a move to another workspace, wins.
  const intent = watchChatOpenIntent()
  const owner = await resolveHost()
  const moved = intent.moved()
  intent.stop()
  if (moved) {
    return
  }
  if (owner.kind === 'host') {
    return openOn(link, owner.target, () => openOrcaChatLink(text, host))
  }
  toast.error(
    owner.kind === 'offline'
      ? translate(
          'auto.lib.openOrcaChatLink.hostOffline',
          "This chat is on {{host}}, which isn't connected. Connect it, then open the link again.",
          { host: owner.name }
        )
      : translate(
          'auto.lib.openOrcaChatLink.hostUnpaired',
          'This chat is on a computer that this Orca is not paired with.'
        ),
    NOTICE
  )
}

async function openOn(
  link: OrcaChatLink,
  host: RuntimeClientTarget,
  retry: () => Promise<void>
): Promise<void> {
  try {
    const result = await openDesktopStructuredSession(
      {
        kind: 'sender',
        party: { address: link.address, terminalHandle: null, orcaSessionId: null },
        messageIds: []
      },
      {
        target: host,
        deps: {
          ...defaultDeps,
          ...structuredSessionOpenFeedback,
          navigateOnly: true,
          ...(link.message ? { mailId: link.message } : {})
        },
        retry
      }
    )
    if (result.kind === 'opened' && link.message) {
      if (result.tab.room) {
        // A group's member opens as the group's room, which cannot scroll to the member's own message.
        toast.info(
          translate('nativeChat.linkedMessageMissing', "Couldn't find that message."),
          NOTICE
        )
      } else if (!result.tab.inOwnerWindow) {
        targetChatMail(result.target.sessionId, link.message)
      }
    }
    if (result.kind === 'terminal') {
      const terminal: Parameters<typeof focusTerminal>[2] = {
        lookupFailure: (failure) => showLookupFailure(failure, undefined)
      }
      await focusTerminal(
        result.handle,
        terminalEnvironmentId(host, result),
        pairedServerTerminalFeedback(terminal, host, result, undefined)
      )
    }
  } catch (error) {
    showLookupFailure(isRuntimeCompatBlockError(error) ? 'update' : 'unreachable', undefined)
  }
}
