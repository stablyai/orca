import { randomBytes } from 'node:crypto'
import { lstat, readdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'

const BUNDLE_NAME = /^\.ho-bundle-[0-9a-f]{16}\.json$/
// A takeover ends within minutes, so an older bundle was left by a daemon that died.
const LEFTOVER_AGE_MS = 60 * 60 * 1000

export function newHandoverBundlePath(dir: string): string {
  return join(dir, `.ho-bundle-${randomBytes(8).toString('hex')}.json`)
}

/** Never rejects. One too young to judge is looked at once more, since the next start may be months away. */
export async function removeLeftoverHandoverBundles(dir: string, lookAgain = true): Promise<void> {
  let waitMs = 0
  for (const name of await readdir(dir).catch(() => [])) {
    if (!BUNDLE_NAME.test(name)) {
      continue
    }
    const path = join(dir, name)
    const info = await lstat(path).catch(() => null)
    if (!info?.isFile()) {
      continue
    }
    const ageMs = Date.now() - info.mtimeMs
    if (ageMs > LEFTOVER_AGE_MS) {
      await unlink(path).catch(() => {})
    } else {
      waitMs = Math.max(waitMs, Math.min(LEFTOVER_AGE_MS, LEFTOVER_AGE_MS - ageMs) + 1_000)
    }
  }
  if (waitMs > 0 && lookAgain) {
    setTimeout(() => void removeLeftoverHandoverBundles(dir, false), waitMs).unref()
  }
}
