// A tool whose tools file names a saved login this computer can't use: nothing is stored under its
// id (a deleted or older-layout file, a moved home folder) or what is stored doesn't open here (a
// reset keychain). What its server offers decides how the owner replaces it: Orca's sign-in, or its
// key entered again.
import type { BotToolProblem, BotToolServer } from '../../../shared/bot-tools'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import {
  botToolCredentialsReader,
  botToolCredentialsTransaction,
  type BotToolCredentialsReader
} from '../bot-tool-credentials'
import { commitBotToolOAuthAsync } from '../bot-tool-credentials-async'
import { botToolAuthOf } from '../bot-tools-path'
import { announceBotToolSignInChanged } from '../bot-tool-sign-in-changed'
import { discoverBotToolAuth } from './bot-tool-oauth-discovery'
import { BotToolSignInError, discoveryOptions, now } from './bot-tool-oauth'
import { signedOutOAuthRecord } from './bot-tool-oauth-record'
import { syncPrivateAuthTrust } from './bot-tool-oauth-trust'
import { isSecureOAuthEndpoint } from './secure-oauth-fetch'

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
// One probe is shared by every caller, so none of their signals stop it: its own deadline does,
// counted from when it is asked for, so a queue for a slot can't stretch it.
const PROBE_DEADLINE_MS = 10_000
let probeDeadlineMs = PROBE_DEADLINE_MS
const probeSlots = new PrioritySemaphore(4)
type CachedFix = {
  at: number
  ttl: number
  fix: Promise<BotToolLostLoginFix>
  /** Set once the probe settles. */
  answer?: BotToolLostLoginFix
  /** What lists show until it settles: the answer before this probe. */
  shown: BotToolLostLoginFix
  /** Tools folders that listed this address, re-read when the answer differs from `shown`. */
  listed: Set<string>
}
const fixes = new BoundedMap<string, CachedFix>({ maxEntries: 256 })

async function probeLostBotToolLoginFix(
  url: string,
  allowPrivateAuthServer?: boolean
): Promise<BotToolLostLoginFix> {
  const deadline = AbortSignal.timeout(probeDeadlineMs)
  let release: (() => void) | undefined
  try {
    release = await probeSlots.acquire(0, deadline)
    const need = await discoverBotToolAuth(url, {
      ...discoveryOptions(deadline, allowPrivateAuthServer),
      clientRefusalIsUnsupported: true
    })
    return need.kind === 'oauth' ? 'sign-in' : need.kind === 'unavailable' ? null : 'key'
  } catch {
    return null
  } finally {
    release?.()
  }
}

function isInsecureOAuthUrl(url: string): boolean {
  try {
    return !isSecureOAuthEndpoint(new URL(url))
  } catch {
    return false
  }
}

function cachedFix(url: string, allowPrivateAuthServer?: boolean): CachedFix {
  const key = `${url}\0${allowPrivateAuthServer ? 'private-auth' : ''}`
  const kept = fixes.get(key)
  if (kept && now() - kept.at < kept.ttl) {
    return kept
  }
  // A settled null is an answer too: only a probe still running falls back to what it showed.
  const shown = !kept ? null : kept.answer !== undefined ? kept.answer : kept.shown
  const entry: CachedFix = {
    at: now(),
    ttl: FIX_TTL_MS,
    fix: probeLostBotToolLoginFix(url, allowPrivateAuthServer),
    shown,
    listed: new Set(kept?.listed)
  }
  fixes.set(key, entry)
  void entry.fix.then((answer) => {
    entry.answer = answer
    if (answer === null && fixes.get(key) === entry) {
      entry.at = now()
      entry.ttl = FAILURE_TTL_MS
    }
    if (answer !== shown) {
      // Folders still showing this lost login re-register on the re-read this triggers.
      const folders = [...entry.listed]
      entry.listed.clear()
      for (const folder of folders) {
        announceBotToolSignInChanged(folder, { displayOnly: true })
      }
    }
  })
  return entry
}

export function lostBotToolLoginFix(
  url: string,
  allowPrivateAuthServer?: boolean
): Promise<BotToolLostLoginFix> {
  if (isInsecureOAuthUrl(url)) {
    return Promise.resolve('key')
  }
  return cachedFix(url, allowPrivateAuthServer).fix
}

function lostLogins(
  reader: BotToolCredentialsReader,
  servers: readonly BotToolServer[]
): (readonly [credential: string, url: string, allowPrivateAuthServer: boolean])[] {
  return servers.flatMap((server) =>
    'url' in server && server.credential && lostBotToolLogin(reader, server)
      ? [[server.credential, server.url, server.allowPrivateAuthServer === true] as const]
      : []
  )
}

/** Each lost login among `servers`, by credential id, with how it is replaced. `signal` stops only this wait. */
export async function lostBotToolLogins(
  reader: BotToolCredentialsReader,
  servers: readonly BotToolServer[],
  signal?: AbortSignal
): Promise<Map<string, BotToolLostLoginFix>> {
  const lost = lostLogins(reader, servers)
  const answers = await waitForPromiseWithSignal(
    Promise.all(lost.map(([, url, allow]) => lostBotToolLoginFix(url, allow))),
    signal
  )
  return new Map(lost.map(([id], i) => [id, answers[i]!]))
}

/**
 * `lostBotToolLogins` without waiting on a server: what each last answered, while a probe runs in
 * the background and, when its answer changes what `folder`'s list shows, has its clients read again.
 */
export function knownLostBotToolLogins(
  reader: BotToolCredentialsReader,
  servers: readonly BotToolServer[],
  folder: string
): Map<string, BotToolLostLoginFix> {
  return new Map(
    lostLogins(reader, servers).map(([id, url, allow]) => {
      if (isInsecureOAuthUrl(url)) {
        return [id, 'key' as const]
      }
      const entry = cachedFix(url, allow)
      entry.listed.add(folder)
      return [id, entry.answer !== undefined ? entry.answer : entry.shown]
    })
  )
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
        fix === 'sign-in'
          ? { kind: 'sign-in' }
          : { kind: 'failed', reason: 'lost-login', detail: BOT_TOOL_LOST_LOGIN }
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
  signal?: AbortSignal,
  allowPrivateAuthServer?: boolean
): Promise<boolean> {
  const need = await discoverBotToolAuth(url, {
    ...discoveryOptions(signal, allowPrivateAuthServer),
    clientRefusalIsUnsupported: true
  })
  if (need.kind !== 'oauth') {
    throw new BotToolSignInError(
      need.kind === 'unavailable'
        ? need.reason === 'private-endpoint'
          ? 'private-endpoint'
          : 'unavailable'
        : 'unsupported'
    )
  }
  const adopted = await botToolCredentialsTransaction(folder, async () => {
    // Re-check inside the transaction: a concurrent remove or edit must not be resurrected, and
    // the trust discovery used may have been turned off since, so the record takes the tool's now.
    const currentTool = await botToolAuthOf(folder, credentialId)
    if (!currentTool || currentTool.url !== url) {
      return undefined
    }
    let adoptedTrust = currentTool.allowPrivateAuthServer
    const committed = await commitBotToolOAuthAsync(
      folder,
      credentialId,
      (current) =>
        current ? undefined : { url, grant: 0, record: signedOutOAuthRecord(url, adoptedTrust) },
      { replaceUnreadable: lost === 'unreadable' }
    )
    if (!committed) {
      return committed
    }
    // Another Orca sharing this folder is outside this transaction: it may have saved (and tried
    // to sync a credential that did not exist yet) while this committed. Put the record back in
    // step with the tool as it stands now; a save landing after this re-read syncs it itself,
    // because the entry exists by then.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const now = await botToolAuthOf(folder, credentialId)
      if (!now || now.url !== url || now.allowPrivateAuthServer === adoptedTrust) {
        break
      }
      adoptedTrust = now.allowPrivateAuthServer
      const synced = syncPrivateAuthTrust(
        folder,
        { credential: credentialId, allowPrivateAuthServer: adoptedTrust },
        botToolCredentialsReader(folder)
      )
      if (synced) {
        break
      }
    }
    return committed
  })
  return Boolean(adopted)
}

/** Test-only: forget every server's answer. */
export function _resetLostBotToolLoginsForTests(): void {
  fixes.clear()
  probeDeadlineMs = PROBE_DEADLINE_MS
}

/** Test-only: a shorter probe deadline, so a test can wait it out. */
export function _setLostBotToolLoginProbeDeadlineForTests(ms: number): void {
  probeDeadlineMs = ms
}
