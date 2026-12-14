// Non-SQLite user data the leader must hand over (pairing state, paired-host registry, small keys), kept in one
// Kubernetes Secret. Every write is a resourceVersion CAS that also checks the Secret's epoch annotation, so an
// ex-leader can't overwrite what a newer term claimed: the API server is the store-level fence.
import { readFile, readdir, mkdir, writeFile, rename, lstat } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { KubeApiError } from './k8s-api.mjs'

export const STATE_EPOCH_ANNOTATION = 'orca.coordinator/state-epoch'
const MAX_STATE_BYTES = 768 * 1024

/** Top-level names (or `dir/*` + name) that are handed over; anything else is local to the replica. Small, bounded
 *  files only: usage logs and caches a new leader rebuilds stay out, so the Secret limit never decides a takeover. */
export const STATE_ALLOWLIST = [
  'orca-devices.json',
  'bot-share-devices.json',
  // Which one-time install link this coordinator adopted: a takeover never adopts it again.
  'pairing-bootstrap.json',
  // Signs connector token mints for host-installation.json's id; a new key locks the host out until a fresh sign-in.
  'connector-host-key.json',
  // Revocations and removals not yet accepted upstream; losing one leaves a revoked device live.
  'mobile-relay-revoke-outbox.json',
  'mobile-push-unregister-outbox.json',
  'bot-share-phone-credential-outbox.json',
  'orca-environments.json',
  'orca-host-instance.json',
  'runtime-network-source-policy.json',
  'orca-profile-index.json',
  'codex-pane-accounts.json',
  'codex-hook-trust.json',
  'claude-observed-config-dirs.json',
  'orca-secret-protection.json',
  'profiles/*/orca-secret-protection.json',
  'profiles/*/ssh-host-keys.json',
  'profiles/*/browser-host-client-identity.json'
]

/** `prefix`: path is a directory on the way to a match (fewer segments than the pattern). */
function matches(pattern, path, prefix = false) {
  const want = pattern.split('/')
  const have = path.split(sep)
  const lengthOk = prefix ? have.length < want.length : have.length === want.length
  return lengthOk && have.every((part, i) => want[i] === '*' || want[i] === part)
}

/** Secret data keys allow [-._a-zA-Z0-9]; '/' becomes '..' (never part of an allowlisted name). */
export function keyOf(path) {
  return path.split(sep).join('..')
}

export function pathOf(key) {
  return key.split('..').join('/')
}

/** Allowlisted regular files under root, as { relativePath: base64 }. Symlinks (identity from Secrets) skipped. */
export async function collectStateFiles(root) {
  const files = {}
  async function walk(dir) {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      const rel = relative(root, path)
      if (entry.isDirectory() && STATE_ALLOWLIST.some((p) => matches(p, rel, true))) {
        await walk(path)
      } else if (entry.isFile() && STATE_ALLOWLIST.some((p) => matches(p, rel))) {
        files[rel] = (await readFile(path)).toString('base64')
      }
    }
  }
  await walk(root)
  const bytes = Object.values(files).reduce((sum, value) => sum + value.length, 0)
  if (bytes > MAX_STATE_BYTES) {
    throw new Error(`Handed-over state is ${bytes} bytes, over the ${MAX_STATE_BYTES} limit of one Secret.`)
  }
  return files
}

/** Top-level user-data names neither replicated nor handed over, for the startup log (decide each explicitly). */
export async function unclassifiedEntries(root, known) {
  const names = await readdir(root).catch(() => [])
  return names.filter(
    (name) =>
      !known.has(name) &&
      !STATE_ALLOWLIST.some((p) => p === name || p.startsWith(`${name}/`)) &&
      !/-(wal|shm|journal|txid)$/.test(name) &&
      !/^\..+-litestream$/.test(name)
  )
}

export class StateSecret {
  constructor({ api, namespace, name }) {
    this.api = api
    this.path = `/api/v1/namespaces/${namespace}/secrets/${name}`
    this.collection = `/api/v1/namespaces/${namespace}/secrets`
    this.name = name
    this.namespace = namespace
    this.lastWritten = undefined
  }

  async read() {
    try {
      return await this.api('GET', this.path)
    } catch (error) {
      if (error instanceof KubeApiError && error.status === 404) {
        return undefined
      }
      throw error
    }
  }

  static epochOf(secret) {
    return Number(secret?.metadata?.annotations?.[STATE_EPOCH_ANNOTATION] ?? 0)
  }

  /**
   * Claims the Secret for `epoch` (only upwards) and returns the files the previous term left. Throws
   * StaleStateError when a newer term already claimed it.
   */
  async claim(epoch) {
    const current = await this.read()
    if (StateSecret.epochOf(current) > epoch) {
      throw new StaleStateError(StateSecret.epochOf(current), epoch)
    }
    const annotations = { ...current?.metadata?.annotations, [STATE_EPOCH_ANNOTATION]: String(epoch) }
    const written = current
      ? await this.api('PUT', this.path, { ...current, metadata: { ...current.metadata, annotations } })
      : await this.api('POST', this.collection, {
          apiVersion: 'v1',
          kind: 'Secret',
          type: 'Opaque',
          metadata: { name: this.name, namespace: this.namespace, annotations },
          data: {}
        })
    this.lastWritten = written.data ?? {}
    return Object.fromEntries(Object.entries(written.data ?? {}).map(([key, value]) => [pathOf(key), value]))
  }

  /** Marks the store seeded (see first-term.mjs); refuses once another term claimed the Secret. */
  async markSeeded(epoch, annotation) {
    const current = await this.read()
    if (StateSecret.epochOf(current) !== epoch) {
      throw new StaleStateError(StateSecret.epochOf(current), epoch)
    }
    const annotations = { ...current.metadata?.annotations, [annotation]: 'true' }
    await this.api('PUT', this.path, { ...current, metadata: { ...current.metadata, annotations } })
  }

  /** Paths whose content differs from the last hand-over (for the log when a write fails). */
  changedSince(files) {
    const last = this.lastWritten ?? {}
    const paths = new Set([...Object.keys(files), ...Object.keys(last).map(pathOf)])
    return [...paths].filter((path) => files[path] !== last[keyOf(path)])
  }

  /** Writes `files` when they changed; refuses (StaleStateError) once another term claimed the Secret. */
  async publish(epoch, files) {
    const data = Object.fromEntries(Object.entries(files).map(([path, value]) => [keyOf(path), value]))
    if (JSON.stringify(data) === JSON.stringify(this.lastWritten)) {
      return false
    }
    const current = await this.read()
    if (StateSecret.epochOf(current) !== epoch) {
      throw new StaleStateError(StateSecret.epochOf(current), epoch)
    }
    const written = await this.api('PUT', this.path, { ...current, data })
    this.lastWritten = written.data ?? {}
    return true
  }
}

export class StaleStateError extends Error {
  constructor(claimed, mine) {
    super(`The state Secret belongs to term ${claimed}; this replica holds term ${mine}.`)
  }
}

/** Writes handed-over files into an empty user-data directory (atomic per file, owner-only). */
export async function restoreStateFiles(root, files) {
  for (const [rel, value] of Object.entries(files)) {
    if (rel.split('/').some((part) => part === '..' || part === '') || !STATE_ALLOWLIST.some((p) => matches(p, rel))) {
      throw new Error(`Refusing to restore unexpected state path ${rel}`)
    }
    const target = join(root, rel)
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    const existing = await lstat(target).catch(() => undefined)
    if (existing?.isSymbolicLink()) {
      continue
    }
    await writeFile(`${target}.restore`, Buffer.from(value, 'base64'), { mode: 0o600 })
    await rename(`${target}.restore`, target)
  }
}
