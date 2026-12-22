import { randomBytes } from 'node:crypto'
import { link, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import {
  getSecretStore,
  hasSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import { providerRelayRoute } from '../provider-relay/provider-relay-route'
import { decryptOrOpenLegacy } from '../credentials/legacy-orca-safe-storage'

const SECRET_FILE = 'mcp-server-set-key.sealed'
const SECRET_HEX = /^[0-9a-f]{64}$/
const DAEMON_START_KEY_INFO = 'orca mcp-server-set-key v1'

let secret: Promise<Buffer | null> | null = null
let runOnly: Buffer | null = null
/** Only the current daemon start's key: a replaced start's agents read as changed anyway. */
let daemonStartKey: { nonce: string; key: Buffer } | null = null
let inFlightDaemonKey: Promise<Buffer> | null = null

/**
 * This install's key for `mcpServerSetKey`: 32 random bytes kept in userData sealed by the OS
 * keychain through Orca's secret store, so the file itself needs no privacy. Where nothing can seal
 * it (a host with no keychain, such as an SSH host or a keyring-less Linux desktop), the key belongs
 * to the daemon start new chats go to: derived in memory from that authenticated start's private
 * token and its launch nonce, so an agent it kept still matches after the app or orcad restarts, a
 * new daemon start gets a new key, and nothing is written. With no daemon either, it lives in memory
 * for this run alone: a kept agent's next launch then reads as changed and gets a fresh agent, which
 * is safe.
 */
export function mcpServerSetKeySecret(): Promise<Buffer> {
  const kept = (secret ??= loadSecret().catch(() => null))
  return kept.then((sealed) => sealed ?? daemonStartSecret())
}

function daemonStartSecret(): Promise<Buffer> {
  if (!providerRelayRoute()) {
    runOnly ??= randomBytes(32)
    return Promise.resolve(runOnly)
  }
  if (!inFlightDaemonKey) {
    inFlightDaemonKey = resolveDaemonStartSecret().finally(() => {
      inFlightDaemonKey = null
    })
  }
  return inFlightDaemonKey
}

async function resolveDaemonStartSecret(): Promise<Buffer> {
  const client = await providerRelayRoute()
    ?.current()
    .catch(() => null)
  const nonce = client?.getDaemonIdentity()?.launchNonce
  if (client && nonce) {
    if (daemonStartKey?.nonce === nonce) {
      return daemonStartKey.key
    }
    const derived = client.deriveStartKey?.(DAEMON_START_KEY_INFO) ?? null
    if (derived) {
      daemonStartKey = { nonce: derived.launchNonce, key: derived.key }
      return derived.key
    }
    // Re-check after derivation: only pin a run-local key to this start if the start is still current.
    const currentNonce = client.getDaemonIdentity()?.launchNonce
    if (currentNonce && currentNonce === nonce) {
      const fallback = randomBytes(32)
      daemonStartKey = { nonce, key: fallback }
      return fallback
    }
    if (currentNonce) {
      const retried = client.deriveStartKey?.(DAEMON_START_KEY_INFO) ?? null
      if (retried) {
        daemonStartKey = { nonce: retried.launchNonce, key: retried.key }
        return retried.key
      }
    }
  }
  runOnly ??= randomBytes(32)
  return runOnly
}

/** Test-only: forget every key, as a restarted process would. */
export function _resetMcpServerSetKeySecretForTests(): void {
  secret = null
  runOnly = null
  daemonStartKey = null
  inFlightDaemonKey = null
}

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && 'code' in error && error.code === code

function sealingStore(): SecretStore | null {
  if (!hasSecretStore()) {
    return null
  }
  const store = getSecretStore()
  const kind = store.describeSealing?.().kind
  // A host key is itself a file whose privacy can't be proven everywhere (macOS ACLs), and a mock
  // keychain (a test switch) seals with a fixed password, so only the real OS keychain seals this.
  const real = kind === 'os-keychain' && store.mockKeychain?.() !== true
  return store.isEncryptionAvailable() && real ? store : null
}

/** The kept secret, or null when there is none; throws when it can't be unsealed or is malformed. */
async function readSealed(store: SecretStore, path: string): Promise<Buffer | null> {
  let sealed: Buffer
  try {
    sealed = await readFile(path)
  } catch (error) {
    if (hasCode(error, 'ENOENT')) {
      return null
    }
    throw error
  }
  const opened = await decryptOrOpenLegacy(sealed, () => store.decryptString(sealed))
  const kept = opened.plaintext.trim()
  if (!SECRET_HEX.test(kept)) {
    throw new Error('MCP server set key secret is malformed')
  }
  if (opened.legacy) {
    await resealLegacySecret(store, path, kept)
  }
  return Buffer.from(kept, 'hex')
}

// Sealed before the Quibo rename: replace it whole under the current key, keeping the same secret.
async function resealLegacySecret(store: SecretStore, path: string, hex: string): Promise<void> {
  const staging = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.staging`
  try {
    await writeFile(staging, await (store.encryptStringAsync?.(hex) ?? store.encryptString(hex)))
    await rename(staging, path)
  } catch {
    console.warn('[mcp-server-set-key] could not re-seal a secret saved before the rename')
    await rm(staging, { force: true }).catch(() => undefined)
  }
}

/** The keychain-sealed key, or null where nothing can seal it. */
async function loadSecret(): Promise<Buffer | null> {
  const store = sealingStore()
  if (!store) {
    return null
  }
  const path = join(getCanonicalUserDataPath(), SECRET_FILE)
  const kept = await readSealed(store, path)
  if (kept) {
    return kept
  }
  const fresh = randomBytes(32)
  const hex = fresh.toString('hex')
  const sealed = await (store.encryptStringAsync?.(hex) ??
    Promise.resolve(store.encryptString(hex)))
  const staging = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.staging`
  try {
    // Written whole, then linked in: no reader sees a partial file, and the first to link wins.
    await writeFile(staging, sealed)
    await link(staging, path)
    return fresh
  } catch (error) {
    if (!hasCode(error, 'EEXIST')) {
      throw error
    }
    const winner = await readSealed(store, path)
    if (!winner) {
      throw error
    }
    return winner
  } finally {
    await rm(staging, { force: true }).catch(() => undefined)
  }
}
