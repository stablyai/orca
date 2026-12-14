// Orca's own sign-in to a server in the host's list: which one it has, signing out of it, and
// telling clients when one changes outside an mcpServers.* call.
import { resolve } from 'node:path'
import type { McpServer } from '../../shared/mcp-servers/mcp-servers'
import { readBotToolCredentialsReader } from '../bots/bot-tool-credentials-async'
import {
  onBotToolSignInChanged,
  type BotToolSignInChangeMeta
} from '../bots/bot-tool-sign-in-changed'
import type { BotToolOAuthKey } from '../bots/tool-oauth/bot-tool-oauth'
import { adoptLostBotToolSignIn, lostBotToolLogin } from '../bots/tool-oauth/bot-tool-lost-login'
import { syncPrivateAuthTrust } from '../bots/tool-oauth/bot-tool-oauth-trust'
import { signOutBotTool } from '../bots/tool-oauth/bot-tool-oauth-revoke'
import { entryById, storedView } from './mcp-host-list'
import { mcpHostListFolder } from './mcp-host-list-folder'
import { McpServersError } from './mcp-servers-error'

export const noSignIn = (): McpServersError =>
  new McpServersError('mcp_server_no_sign_in', 'Orca doesn’t sign in to this server.')

/**
 * The server's sign-in, when Orca signs in to it. `starting`: a new sign-in starts on it, so a
 * lost or unreadable saved entry is replaced with a signed-out sign-in, but only when the address
 * asks for one: a key server keeps its entry for Edit. Throws `BotToolSignInError` when the
 * address can't be signed in to.
 */
export async function mcpServerSignInKey(
  id: string,
  folder = mcpHostListFolder(),
  starting?: { signal?: AbortSignal }
): Promise<BotToolOAuthKey | null> {
  const { server } = await entryById(folder, id)
  const credentialId = 'url' in server ? server.credential : undefined
  if (!('url' in server) || !credentialId) {
    return null
  }
  const key = { folder, credentialId }
  const stored = await readBotToolCredentialsReader(folder)
  if (stored.oauth(credentialId)) {
    // As ownedSignInKey: never hand out a record more permissive than its tool.
    const inStep = syncPrivateAuthTrust(
      folder,
      { credential: credentialId, allowPrivateAuthServer: server.allowPrivateAuthServer },
      stored
    )
    return inStep ? key : null
  }
  const lost = starting ? lostBotToolLogin(stored, server) : null
  if (!lost) {
    return null
  }
  const replaced = await adoptLostBotToolSignIn(
    folder,
    credentialId,
    server.url,
    lost,
    starting?.signal,
    server.allowPrivateAuthServer
  )
  // Not replaced: it opens again, or went, since it was read; the next press reads it afresh.
  return replaced ? key : null
}

/** Signs Orca out of the server: its tokens are revoked, and its row reads signed out, ready to sign in again. */
export async function signOutMcpServer(
  id: string,
  folder = mcpHostListFolder()
): Promise<McpServer> {
  const before = await storedView(folder, id)
  const key = await mcpServerSignInKey(id, folder)
  if (key && (before.signIn?.state === 'signed-in' || before.signIn?.state === 'lost')) {
    await signOutBotTool(key)
    return storedView(folder, id)
  }
  // One whose saved entry is lost or doesn't open here has no sign-in to end; an older phone still offers it.
  if (!key && before.signIn?.state !== 'lost') {
    throw noSignIn()
  }
  return before
}

/** Calls `changed` when a sign-in in the host's list changes what its row shows. */
export function onMcpHostListSignInChanged(
  changed: (meta?: BotToolSignInChangeMeta) => void
): () => void {
  return onBotToolSignInChanged((folder, meta) => {
    if (folder === resolve(mcpHostListFolder())) {
      changed(meta)
    }
  })
}
