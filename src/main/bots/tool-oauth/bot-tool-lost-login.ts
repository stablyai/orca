// A tool whose tools file names a saved login this computer can't use: nothing is stored under its
// id (a deleted or older-layout file, a moved home folder) or what is stored doesn't open here (a
// reset keychain). What its server offers decides how the owner replaces it: Orca's sign-in, or its
// key entered again.
import type { BotToolProblem, BotToolServer } from '../../../shared/bot-tools'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import {
  botToolCredentialsTransaction,
  type BotToolCredentialsReader
} from '../bot-tool-credentials'
import { commitBotToolOAuthAsync } from '../bot-tool-credentials-async'
import { discoverBotToolAuth } from './bot-tool-oauth-discovery'
import { BotToolSignInError, discoveryOptions, now } from './bot-tool-oauth'

export type BotToolLostLogin = 'missing' | 'unreadable'

/** How a lost login is replaced: Orca's sign-in, or the key again; null while the server can't say. */
export type BotToolLostLoginFix = 'sign-in' | 'key' | null

/** What the relay tells an agent, and `orca bot tools` its owner, about a lost login. */
export const BOT_TOOL_LOST_LOGIN =
  'Orca can’t find this tool’s saved sign-in or key on this computer. Sign in again, or enter its key again, in Orca.'

export function lostBotToolLogin(
  reader: BotToolCredentialsReader,
  server: BotToolServer
): BotToolLostLogin | null {
  const id = 'url' in server ? server.credential : undefined
  if (!id) {
    return null
  }
  return !reader.has(id) ? 'missing' : reader.unreadable(id) ? 'unreadable' : null
}

// A server's answer is kept 10 minutes; a failed probe (offline, 5xx) is kept briefly so a list
// read and its problems check don't probe an unreachable server back to back.
const FIX_TTL_MS = 10 * 60_000
const FAILURE_TTL_MS = 30_000
type CachedFix = { at: number; ttl: number; fix: Promise<BotToolLostLoginFix> }
const fixes = new BoundedMap<string, CachedFix>({ maxEntries: 256 })

export function lostBotToolLoginFix(url: string): Promise<BotToolLostLoginFix> {
  const kept = fixes.get(url)
  if (kept && now() - kept.at < kept.ttl) {
    return kept.fix
  }
  const fix = Promise.resolve()
    .then(() =>
      discoverBotToolAuth(url, { ...discoveryOptions(), clientRefusalIsUnsupported: true })
    )
    .then(
      (need): BotToolLostLoginFix =>
        need.kind === 'oauth' ? 'sign-in' : need.kind === 'unavailable' ? null : 'key',
      (): BotToolLostLoginFix => null
    )
  const entry: CachedFix = { at: now(), ttl: FIX_TTL_MS, fix }
  fixes.set(url, entry)
  void fix.then((answer) => {
    if (answer === null && fixes.get(url) === entry) {
      entry.at = now()
      entry.ttl = FAILURE_TTL_MS
    }
  })
  return fix
}

/** Each lost login among `servers`, by credential id, with how it is replaced. */
export async function lostBotToolLogins(
  reader: BotToolCredentialsReader,
  servers: readonly BotToolServer[]
): Promise<Map<string, BotToolLostLoginFix>> {
  const lost = servers.flatMap((server) =>
    'url' in server && server.credential && lostBotToolLogin(reader, server)
      ? [[server.credential, server.url] as const]
      : []
  )
  const answers = await Promise.all(lost.map(([, url]) => lostBotToolLoginFix(url)))
  return new Map(lost.map(([id], i) => [id, answers[i]!]))
}

/** A lost saved login as its row's problem: a sign-in, or the key to enter again. */
export function lostBotToolLoginProblems(
  servers: readonly BotToolServer[],
  lost: ReadonlyMap<string, BotToolLostLoginFix>
): Record<string, BotToolProblem> {
  return Object.fromEntries(
    servers.flatMap((server) => {
      const fix = 'url' in server && server.credential ? lost.get(server.credential) : undefined
      if (fix === undefined) {
        return []
      }
      const problem: BotToolProblem =
        fix === 'sign-in' ? { kind: 'sign-in' } : { kind: 'failed', detail: BOT_TOOL_LOST_LOGIN }
      return [[server.name, problem]]
    })
  )
}

/**
 * Starts a lost login over as a signed-out Orca sign-in, when its server offers one; throws
 * `BotToolSignInError` when it doesn't. Answers whether it did: not when the entry came back or
 * changed since it was read.
 */
export async function adoptLostBotToolSignIn(
  folder: string,
  credentialId: string,
  url: string,
  lost: BotToolLostLogin,
  signal?: AbortSignal
): Promise<boolean> {
  const need = await discoverBotToolAuth(url, {
    ...discoveryOptions(signal),
    clientRefusalIsUnsupported: true
  })
  if (need.kind !== 'oauth') {
    throw new BotToolSignInError(need.kind === 'unavailable' ? 'unavailable' : 'unsupported')
  }
  const adopted = await botToolCredentialsTransaction(folder, () =>
    commitBotToolOAuthAsync(
      folder,
      credentialId,
      (current) => (current ? undefined : { url, grant: 0, record: { resource: url } }),
      { replaceUnreadable: lost === 'unreadable' }
    )
  )
  return Boolean(adopted)
}

/** Test-only: forget every server's answer. */
export function _resetLostBotToolLoginsForTests(): void {
  fixes.clear()
}
