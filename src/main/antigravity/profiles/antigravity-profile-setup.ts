import { mkdir, opendir, writeFile } from 'node:fs/promises'
import { dirname, join, sep } from 'node:path'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { AGY_HOME_SKILL_FOLDERS } from '../antigravity-chat-user-skills'
import { readBoundedUserFile } from '../antigravity-orca-home-config-sync'
import { getAntigravityManagedCommand, getAntigravityManagedScriptPath } from '../hook-command'
import { refreshAntigravityHookEntries } from '../hook-entry-refresh'
import { getAntigravityDefaultTimeoutSeconds } from '../hook-timeout-policy'
import { ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME as CLI } from './antigravity-profile-paths'

const configFiles = ['skills.json', 'mcp_config.json', 'config.json', 'hooks.json']
const selectors =
  /^(auth|authentication|modelProvider|gateway|selectedAuthType|authType|authMethod|idToken|apiKey|accessToken|refreshToken|credentials)$/i

function settings(bytes: Buffer) {
  const parsed: unknown = parseJsonWithoutByteOrderMark(bytes.toString())
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid Antigravity configuration')
  }
  return Buffer.from(
    JSON.stringify(parsed, (key, value) =>
      selectors.test(key.replaceAll('_', '')) ? undefined : value
    )
  )
}

async function sourceEntry(root: string, path: string) {
  let entry
  let current = root
  for (const segment of path.split(sep)) {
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
  prior?: string
) {
  const external = join(userHome, '.gemini')
  if ((await lstatIfPresent(external))?.isSymbolicLink()) {
    throw new Error('Linked Gemini home')
  }
  let remaining = 4 * 1024 * 1024
  const copy = async (path: string, root = external) => {
    signal.throwIfAborted()
    const entry = await sourceEntry(root, path)
    if (!entry?.isFile()) {
      return
    }
    let bytes = await readBoundedUserFile(join(root, path), entry)
    if (!bytes) {
      return
    }
    remaining -= bytes.length
    if (remaining < 0) {
      throw new Error('Antigravity profile inputs exceed 4 MiB')
    }
    if (
      path === join(CLI, 'installation_id') &&
      !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(bytes.toString().trim())
    ) {
      return
    }
    if (path === join(CLI, 'settings.json') || path === join('config', 'config.json')) {
      bytes = settings(bytes)
    }
    if (path === join('config', 'hooks.json')) {
      bytes = Buffer.from(
        refreshAntigravityHookEntries(
          bytes.toString(),
          (event) => getAntigravityManagedCommand(getAntigravityManagedScriptPath(), event),
          getAntigravityDefaultTimeoutSeconds()
        )
      )
    }
    const destination = join(profileDir, path)
    await sourceEntry(profileDir, path)
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
    await writeFile(destination, bytes, { flag: 'wx', mode: 0o600 })
  }
  await copy(join(CLI, 'installation_id'), prior ?? external)
  for (const path of [
    'AGENTS.md',
    'GEMINI.md',
    join(CLI, 'settings.json'),
    ...configFiles.map((name) => join('config', name))
  ]) {
    await copy(path)
  }

  // Rules and skill packages only. Limit both directory enumeration and payload.
  const folders = [
    join('config', 'rules'),
    ...AGY_HOME_SKILL_FOLDERS.map(([, target]) => join(...target))
  ]
  let entries = 0
  for (const folder of folders) {
    if (!(await sourceEntry(external, folder))?.isDirectory()) {
      continue
    }
    for await (const entry of await opendir(join(external, folder))) {
      signal.throwIfAborted()
      if (++entries > 512) {
        throw new Error('Too many Antigravity profile inputs')
      }
      const path = join(folder, entry.name)
      if (entry.isDirectory() && path.split(sep).length <= 6) {
        folders.push(path)
      } else if (!entry.isDirectory()) {
        await copy(path)
      }
    }
  }
}
