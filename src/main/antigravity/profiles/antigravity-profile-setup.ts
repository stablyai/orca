import { linkMcpLogin } from './agy-mcp-login'
import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import { installationBytes } from '../antigravity-installation-id'
import { open } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import { openDirectory } from '../../../shared/open-directory'
import { parseJsonWithoutByteOrderMark as parseJson } from '../../../shared/text/byte-order-mark'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { AGY_HOME_SKILL_FOLDERS } from '../antigravity-chat-user-skills'
import { openPinnedSubdirectory, readBoundedUserFile } from '../antigravity-orca-home-config-sync'
import { getAntigravityManagedCommand, getAntigravityManagedScriptPath } from '../hook-command'
import { refreshAntigravityHookEntries } from '../hook-entry-refresh'
import { getAntigravityDefaultTimeoutSeconds } from '../hook-timeout-policy'
import { ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME as CLI } from './antigravity-profile-paths'

const configFiles = ['skills.json', 'mcp_config.json', 'config.json', 'hooks.json'].map((name) =>
  join('config', name)
)
const privateFile =
  /^\.|secret|credential|password|token|service[-_]?account|id_rsa|id_ed25519|\.(pem|key|p12|pfx)$/i
const selectors =
  /^(auth|authentication|modelProvider|gateway|selectedAuthType|authType|authMethod|apiKey|credentials|authorization|cookie|env)$|(?:headers|token|secret|password|privatekey)$/i
const secret =
  /bearer\s|:\/\/[^/\s]+@|[?&](?:access_token|api_key|token|secret|auth|key)=|(?:cookie|authorization)\s*:/i
const sensitive =
  /bearer|cookie|token|secret|auth(?:orization)?\b|password|credential|(?:private|api)[-_]?key/i

function scrub(value: unknown, strict = false, mcp = false): boolean {
  if (typeof value === 'string' && /[?@]/.test(value)) {
    try {
      const { username, password, searchParams } = new URL(value)
      const privateKey = /token|secret|key|auth|pass|sig|session|cookie|cred/i
      if (username || password || [...searchParams.keys()].some((key) => privateKey.test(key))) {
        return true
      }
    } catch {
      // Non-URL strings still need the header and argument checks below.
    }
  }
  if (!value || typeof value !== 'object') {
    return typeof value === 'string' && (secret.test(value) || (strict && sensitive.test(value)))
  }
  for (const [key, child] of Object.entries(value)) {
    if (
      selectors.test(key.replace(/[-_]/g, '')) ||
      (strict && sensitive.test(key)) ||
      scrub(child, strict || (mcp && /^args$/i.test(key)), mcp)
    ) {
      if (strict) {
        return true
      }
      Reflect.deleteProperty(value, key)
    }
  }
  return false
}

function settings(bytes: Buffer, mcp: boolean) {
  const parsed = parseJson(bytes.toString())
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid Antigravity configuration')
  }
  scrub(parsed, false, mcp)
  return Buffer.from(JSON.stringify(parsed))
}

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
  prior?: string,
  upgrading = false
) {
  const external = join(userHome, '.gemini')
  if (agyProfileRoutingEnabled()) {
    await linkMcpLogin(userHome, join(profileDir, CLI), assertReserved)
  }
  let remaining = 4 * 1024 * 1024
  const copyFile = async (path: string, root = external) => {
    signal.throwIfAborted()
    const entry = await sourceEntry(root, path)
    let bytes =
      agyProfileRoutingEnabled() && path === join(CLI, 'installation_id')
        ? await installationBytes(join(root, path), dirname(dirname(profileDir)))
        : entry?.isFile() && (await readBoundedUserFile(join(root, path), entry))
    if (!bytes) {
      return
    }
    if (remaining < bytes.length) {
      throw new Error('Antigravity profile inputs exceed 4 MiB')
    }
    if (
      basename(path) === 'installation_id' &&
      !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(bytes.toString().trim())
    ) {
      return
    }
    if (path === join(CLI, 'settings.json') || configFiles.includes(path)) {
      bytes = settings(bytes, basename(path) === 'mcp_config.json')
    } else if (/\.json$/i.test(path)) {
      try {
        const text = bytes.toString()
        if (sensitive.test(text) || scrub(parseJson(text), true)) {
          return
        }
      } catch {
        return
      }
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
    const segments = [basename(profileDir), ...path.split(sep)]
    const file = segments.pop()!
    await assertReserved()
    const options = { create: true, rejectLinks: true }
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
        remaining -= bytes.length
      } finally {
        await handle.close()
      }
    } finally {
      await pinned.close()
    }
  }
  const optional = (error: unknown) => {
    signal.throwIfAborted()
    if (!upgrading) {
      throw error
    }
  }
  const copy = (path: string, root?: string) => copyFile(path, root).catch(optional)
  await copy(join(CLI, 'installation_id'), prior ?? external)
  await copy(join('antigravity-ide', 'installation_id'), prior ?? external)
  for (const path of ['AGENTS.md', 'GEMINI.md', join(CLI, 'settings.json'), ...configFiles]) {
    await copy(path)
  }

  const folders = [
    join('config', 'rules'),
    ...AGY_HOME_SKILL_FOLDERS.map(([, target]) => join(...target))
  ]
  let entries = 0
  const visit = async (folder: string) => {
    signal.throwIfAborted()
    if (!(await sourceEntry(external, folder))?.isDirectory()) {
      return
    }
    signal.throwIfAborted()
    for await (const entry of await openDirectory(join(external, folder))) {
      signal.throwIfAborted()
      if (++entries > 512) {
        throw new Error('Too many Antigravity profile inputs')
      }
      if (privateFile.test(entry.name)) {
        continue
      }
      const path = join(folder, entry.name)
      if (entry.isDirectory() && path.split(sep).length <= 6) {
        folders.push(path)
      } else if (!entry.isDirectory()) {
        await copy(path)
      }
    }
  }
  for (const folder of folders) {
    await visit(folder).catch(optional)
    if (entries > 512) {
      break
    }
  }
}
