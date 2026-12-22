import { linkTerminalHistoryFiles } from './agy-terminal-history'
import { linkMcpLogin } from './agy-mcp-login'
import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import { installationBytes } from '../antigravity-installation-id'
import { open, realpath } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import { openDirectory } from '../../../shared/open-directory'
import { parseJsonWithoutByteOrderMark as parseJson } from '../../../shared/text/byte-order-mark'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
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
  const source = await realpath(join(root, path))
  const entry = await lstatIfPresent(source)
  if (!entry || (!entry.isFile() && !entry.isDirectory()) || privateFile.test(basename(source))) {
    throw new Error('Unsafe Antigravity profile input')
  }
  return { source, entry }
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
  if (agyProfileRoutingEnabled()) {
    if (process.platform !== 'win32') {
      // Even a non-terminal agy launch can create the summaries database.
      await assertReserved()
      await linkTerminalHistoryFiles(profileDir)
    }
    await linkMcpLogin(userHome, join(profileDir, CLI), assertReserved)
  }
  let remaining = 4 * 1024 * 1024
  const installation = join(CLI, 'installation_id')
  const read = async (root: string, path: string) => {
    if (agyProfileRoutingEnabled() && path === installation) {
      return installationBytes(join(root, path), dirname(dirname(profileDir)))
    }
    const { source, entry } = await sourceEntry(root, path)
    if (!entry.isFile() || entry.size > remaining) {
      throw new Error('Invalid Antigravity profile input')
    }
    return readBoundedUserFile(source, entry)
  }
  const copyFile = async (path: string, root = external) => {
    signal.throwIfAborted()
    let bytes = await read(root, path)
    if (!bytes) {
      return
    }
    remaining -= bytes.length
    if (remaining < 0) {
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
      } finally {
        await handle.close()
      }
    } finally {
      await pinned.close()
    }
  }
  const optional = (error: unknown) => {
    signal.throwIfAborted()
    if (!isDefinitiveAbsence(error)) {
      console.warn('[antigravity] Skipped an unreadable or oversized profile input.')
    }
  }
  const copy = (path: string, root?: string) => copyFile(path, root).catch(optional)
  const seedId = agyProfileRoutingEnabled() ? copyFile : copy
  await seedId(installation, prior ?? external)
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
    const { source, entry: folderEntry } = await sourceEntry(external, folder)
    if (!folderEntry.isDirectory()) {
      return
    }
    signal.throwIfAborted()
    for await (const entry of await openDirectory(source)) {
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
    if (entries > 512 || !remaining) {
      break
    }
    await visit(folder).catch(optional)
  }
}
