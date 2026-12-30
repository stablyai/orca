import { open, rm } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import {
  openPinnedSubdirectory,
  readBoundedUserFile
} from '../orca-home/antigravity-orca-home-config-sync'
import { ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME as CLI } from './antigravity-profile-paths'

async function sourceEntry(root: string, path: string) {
  let entry
  let current = dirname(root)
  for (const segment of [basename(root), ...path.split(sep)]) {
    current = join(current, segment)
    entry = await lstatIfPresent(current)
    if (!entry) {
      return
    }
    if (
      entry.isSymbolicLink() ||
      (!entry.isDirectory() && (!entry.isFile() || entry.nlink !== 1n))
    ) {
      throw new Error('Unsafe Antigravity profile input')
    }
  }
  return entry
}

// Only called for a newly reserved, unpublished directory. Never resync CLI-owned files.
export async function seedAntigravityProfile(
  profileDir: string,
  userHome: string,
  signal: AbortSignal,
  assertReserved: () => Promise<void>,
  prior?: string
) {
  const external = join(userHome, '.gemini')
  const copy = async (path: string, root: string) => {
    signal.throwIfAborted()
    const entry = await sourceEntry(root, path)
    const bytes = entry?.isFile() && (await readBoundedUserFile(join(root, path), entry))
    if (!bytes || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(bytes.toString().trim())) {
      return
    }
    const segments = [basename(profileDir), ...path.split(sep)]
    const file = segments.pop()!
    await assertReserved()
    const options = { create: false, rejectLinks: true }
    const pinned = await openPinnedSubdirectory(dirname(profileDir), segments, options)
    if (!pinned) {
      throw new Error('Unsafe profile directory')
    }
    try {
      await pinned.assertStillContained()
      await assertReserved()
      const handle = await open(join(pinned.dirPath, file), 'wx', 0o600)
      try {
        await assertReserved()
        await pinned.assertStillContained()
        await handle.writeFile(bytes)
      } finally {
        await handle.close()
      }
    } finally {
      await pinned.close()
    }
  }
  await copy(join(CLI, 'installation_id'), prior ?? external)
}

// agy can create these during login. The first terminal links them to the shared files.
export async function clearStagedSettings(app: string) {
  const files = ['settings.json', 'mcp_oauth_tokens.json', 'keybindings.json', 'history.jsonl']
  for (const name of files) {
    await rm(join(app, name), { force: true })
  }
  const cache = await openPinnedSubdirectory(app, ['cache'], { create: false, rejectLinks: true })
  if (cache) {
    try {
      await cache.assertStillContained()
      await rm(join(cache.dirPath, 'onboarding.json'), { force: true })
    } finally {
      await cache.close()
    }
  }
}
