/**
 * Asks the document a tab now shows whether Orca filled a saved password into it for an agent.
 * Only the tab's top frame is asked, and only its answer counts (see browser-password-agent-guests).
 */
import { randomUUID } from 'node:crypto'
import { BROWSER_PASSWORDS_TO_GUEST_CHANNELS } from '../../shared/browser/passwords/browser-passwords-types'
import type { BrowserPasswordAgentDocumentQuery } from '../../shared/browser/passwords/browser-password-agent-login'
import {
  browserPasswordAgentGuest,
  requestBrowserPasswordAgentReply
} from './browser-password-agent-guests'

// Why short: the preload answers within one IPC round trip; a document without it never answers,
// and the agent's page tools wait on this.
const DOCUMENT_REPLY_TIMEOUT_MS = 2000

/** True or false from the preload; null when the tab is not watched or no answer came. */
export async function askBrowserPasswordAgentDocument(
  webContentsId: number
): Promise<boolean | null> {
  const handle = browserPasswordAgentGuest(webContentsId)
  if (!handle) {
    return null
  }
  const query: BrowserPasswordAgentDocumentQuery = { requestId: randomUUID() }
  const reply = await requestBrowserPasswordAgentReply(
    webContentsId,
    handle.guest.mainFrame,
    BROWSER_PASSWORDS_TO_GUEST_CHANNELS.agentDocument,
    query,
    DOCUMENT_REPLY_TIMEOUT_MS
  )
  if (typeof reply === 'object' && reply !== null && 'vaultFilled' in reply) {
    return reply.vaultFilled === true
  }
  return null
}
