import { createHash } from 'node:crypto'
import { createReadStream, realpath as realpathCallback, realpathSync, statSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { promisify } from 'node:util'
import { dedupeInFlightRun } from '../../../runtime/concurrency/in-flight-run-dedupe'

// Match realpathSync's spelling on Windows SUBST drives so async and sync fingerprints agree.
const resolveFingerprintPath = promisify(realpathCallback)

type BinaryStat = { size: number; mtimeMs: number; ctimeMs: number; ino: number }

// Inode and ctime differ between identical installs on other machines (an HA coordinator's next leader), so
// they only decide when to rehash locally; the persisted fingerprint uses the bytes, which still catch an
// equal-size atomic replacement with a preserved mtime.
const digests = new Map<string, { local: string; digest: string }>()
const digesting = new Map<string, Promise<string>>()

export async function fingerprintCodex(codexPath: string): Promise<string | null> {
  try {
    const realPath = await resolveFingerprintPath(codexPath)
    const info = await stat(realPath)
    const local = localStatKey(realPath, info)
    const digest =
      cachedDigest(realPath, local) ??
      (await dedupeInFlightRun(digesting, local, async () =>
        rememberDigest(realPath, local, await digestFile(realPath))
      ))
    return formatFingerprint(realPath, info, digest)
  } catch {
    return null
  }
}

/** The binary's bytes are not hashed yet; fingerprintCodexSync started that off the main thread. */
export const CODEX_DIGEST_PENDING: unique symbol = Symbol('codex digest pending')

export function fingerprintCodexSync(
  codexPath: string
): string | null | typeof CODEX_DIGEST_PENDING {
  try {
    const realPath = realpathSync(codexPath)
    const info = statSync(realPath)
    const digest = cachedDigest(realPath, localStatKey(realPath, info))
    if (digest === undefined) {
      void fingerprintCodex(codexPath)
      return CODEX_DIGEST_PENDING
    }
    return formatFingerprint(realPath, info, digest)
  } catch {
    return null
  }
}

function localStatKey(realPath: string, info: BinaryStat): string {
  return `${realPath}:${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.ino}`
}

function cachedDigest(realPath: string, local: string): string | undefined {
  const cached = digests.get(realPath)
  return cached?.local === local ? cached.digest : undefined
}

function rememberDigest(realPath: string, local: string, digest: string): string {
  digests.set(realPath, { local, digest })
  return digest
}

async function digestFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

function formatFingerprint(realPath: string, info: BinaryStat, digest: string): string {
  return `${realPath}:${info.size}:${info.mtimeMs}:sha256-${digest}`
}
