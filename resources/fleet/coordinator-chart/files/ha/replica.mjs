// Litestream driver: finds the coordinator's SQLite databases, writes the replicate config for one epoch's prefix,
// restores a prefix into an empty user-data directory, and reports when every database has a replica.
import { spawn } from 'node:child_process'
import { open, readdir, mkdir, writeFile, stat } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'

// Regenerable or bulky user-data trees: never replicated, never scanned.
export const SKIPPED_DIRS = new Set([
  'Cache',
  'Code Cache',
  'GPUCache',
  'Crashpad',
  'Partitions',
  'blob_storage',
  'logs',
  'terminal-history',
  'speech-models',
  'Dictionaries',
  'shell-wrappers',
  'daemon'
])

/** SQLite in WAL mode: header magic plus write/read version 2 (bytes 18, 19). */
async function isWalDatabase(path) {
  let handle
  try {
    handle = await open(path, 'r')
    const header = Buffer.alloc(20)
    const { bytesRead } = await handle.read(header, 0, 20, 0)
    return (
      bytesRead === 20 &&
      header.toString('latin1', 0, 16) === 'SQLite format 3\u0000' &&
      header[18] === 2 &&
      header[19] === 2
    )
  } catch {
    return false
  } finally {
    await handle?.close()
  }
}

/** Relative paths of every WAL-mode database under `root`, sorted; backups and sidecars excluded. */
export async function discoverDatabases(root) {
  const found = []
  async function walk(dir) {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) {
          await walk(path)
        }
      } else if (
        entry.isFile() &&
        !/-(wal|shm|journal|txid)$/.test(entry.name) &&
        !entry.name.includes('.backup.') &&
        (await isWalDatabase(path))
      ) {
        found.push(relative(root, path))
      }
    }
  }
  await walk(root)
  return found.sort()
}

/** Where one epoch's copy of a database lives in the replica store. */
export function replicaLocation(store, epoch, dbRelativePath) {
  const key = `epoch-${epoch}/${dbRelativePath}`
  return store.kind === 'file'
    ? { path: join(store.root, key) }
    : {
        type: 's3',
        bucket: store.bucket,
        path: `${store.prefix}/${key}`,
        endpoint: store.endpoint,
        'force-path-style': true
      }
}

export function replicaUrl(store, epoch, dbRelativePath) {
  const location = replicaLocation(store, epoch, dbRelativePath)
  if (store.kind === 'file') {
    return `file://${location.path}`
  }
  const query = new URLSearchParams({ endpoint: store.endpoint, forcePathStyle: 'true' })
  return `s3://${store.bucket}/${location.path}?${query}`
}

/** Litestream config (YAML is a superset of JSON) replicating `databases` into this epoch's prefix. */
export function replicateConfig(store, epoch, userData, databases) {
  return JSON.stringify(
    {
      ...(store.kind === 's3' ? { 'access-key-id': '${AWS_ACCESS_KEY_ID}', 'secret-access-key': '${AWS_SECRET_ACCESS_KEY}' } : {}),
      'shutdown-sync-timeout': '10s',
      dbs: databases.map((db) => ({
        path: join(userData, db),
        'busy-timeout': '5s',
        replica: { ...replicaLocation(store, epoch, db), 'sync-interval': '1s' }
      }))
    },
    null,
    2
  )
}

export async function writeReplicateConfig(path, store, epoch, userData, databases) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, replicateConfig(store, epoch, userData, databases), { mode: 0o600 })
}

function run(binary, args, { timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    const out = []
    const err = []
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.stdout.on('data', (chunk) => out.push(chunk))
    child.stderr.on('data', (chunk) => err.push(chunk))
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      const stdout = Buffer.concat(out).toString('utf8')
      const stderr = Buffer.concat(err).toString('utf8')
      if (code === 0) {
        resolve(stdout)
      } else {
        reject(new Error(`${binary} ${args[0]} failed (${signal ?? code}): ${stderr.trim().slice(-500)}`))
      }
    })
  })
}

/**
 * Restores every database of `epoch`'s prefix into the (empty) user-data directory. The Lease names this copy as
 * complete, so a database missing from the store is an error, never an empty start.
 */
export async function restoreDatabases({ litestream, store, epoch, userData, databases, timeoutMs = 120_000 }) {
  for (const db of databases) {
    const output = join(userData, db)
    await mkdir(dirname(output), { recursive: true })
    await run(litestream, ['restore', '-integrity-check', 'quick', '-o', output, replicaUrl(store, epoch, db)], {
      timeoutMs
    })
    const restored = await stat(output).catch(() => undefined)
    if (!restored?.isFile() || restored.size === 0) {
      throw new Error(`restore of ${db} from term ${epoch} produced no database`)
    }
  }
}

/**
 * Ships every database once, now. Continuous `replicate` initializes a database only on its first WAL change, so
 * an idle coordinator would never get a copy; this seeds the epoch's prefix before continuous replication starts.
 */
export async function snapshotOnce({ litestream, configPath, timeoutMs = 120_000 }) {
  await run(litestream, ['replicate', '-config', configPath, '-once', '-force-snapshot'], { timeoutMs })
}

/** True once each database has at least one LTX file in this epoch's prefix. */
export async function replicasPresent({ litestream, store, epoch, databases }) {
  for (const db of databases) {
    let listed
    try {
      listed = JSON.parse(await run(litestream, ['ltx', '-json', replicaUrl(store, epoch, db)], { timeoutMs: 15_000 }))
    } catch {
      return false
    }
    if (!Array.isArray(listed) || listed.length === 0) {
      return false
    }
  }
  return true
}
