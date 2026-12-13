import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { mkdir, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, parse as parsePath, resolve } from 'node:path'
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml'
import { applyEdits, modify, parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { writeFileAtomically } from '../../filesystem/atomic-file-publication'
import {
  publishPrivateAgentConfig,
  readAgentConfigText
} from '../../mcp-servers/agent-configs/agent-config-file-write'
import { isHardLinkUnsupported } from '../../filesystem/hard-link-unsupported-error'
import { grantCodexProjectTrustOffMain } from '../../codex/trust/project-trust/codex-project-trust-worker-client'
import { runExclusivelyForCodexTrustConfig } from '../../codex/trust/toml/codex-trust-config-mutation-queue'
import { isPlainObject } from '../../agent-hooks/installation/configuration/hooks-json-read'
import { canonicalizeAgentTrustPath as canonicalize } from './agent-trust-path-canonicalization'
import { recordOrcaCreatedAntigravityTrust } from './antigravity-workspace-trust-ownership'
import type { TuiAgentConfig } from '../../../shared/agent-launch/catalog/tui-agent-config-types'
import { cursorWorkspaceSlug } from '../../../shared/agent-launch/cursor-workspace-slug'

export type AgentTrustPreset = NonNullable<TuiAgentConfig['preflightTrust']>

// Prewrite workspace trust so first-launch menus cannot consume a drafted URL as input.
// Trust artifacts preserve the agent’s approval and sandbox policy.

export function markCursorWorkspaceTrusted(workspacePath: string, home: string): void {
  const absPath = canonicalize(workspacePath)
  const slug = cursorWorkspaceSlug(absPath)
  if (!slug) {
    return
  }
  const trustDir = join(home, '.cursor', 'projects', slug)
  const trustFile = join(trustDir, '.workspace-trusted')
  if (existsSync(trustFile)) {
    return
  }
  mkdirSync(trustDir, { recursive: true })
  const payload = JSON.stringify(
    { trustedAt: new Date().toISOString(), workspacePath: absPath },
    null,
    2
  )
  writeFileAtomically(trustFile, `${payload}\n`)
}

export function markCopilotFolderTrusted(
  workspacePath: string,
  home: string,
  env?: Record<string, string | undefined>
): void {
  const absPath = canonicalize(workspacePath)
  const copilotHome = env?.COPILOT_HOME?.trim()
  const configDir = copilotHome && isAbsolute(copilotHome) ? copilotHome : join(home, '.copilot')
  const configPath = join(configDir, 'config.json')
  let originalText: string | null = null
  let config: Record<string, unknown> = {}
  try {
    const raw = readFileSync(configPath, 'utf-8').replace(/^\uFEFF/, '')
    const errors: ParseError[] = []
    const parsed: unknown = parseJsonc(raw, errors, { allowTrailingComma: true })
    if (errors.length > 0 || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      console.warn(`[agent-trust] skipping unparseable Copilot config at ${configPath}`)
      return
    }
    originalText = raw
    config = Object.fromEntries(Object.entries(parsed))
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
      console.warn(
        `[agent-trust] skipping unreadable Copilot config at ${configPath}${code ? ` (${code})` : ''}`
      )
      return
    }
  }
  const existing = Array.isArray(config.trustedFolders) ? (config.trustedFolders as unknown[]) : []
  const normalizedExisting = existing.map((entry) =>
    typeof entry === 'string' ? canonicalize(entry) : null
  )
  if (normalizedExisting.includes(absPath)) {
    return
  }
  const next = [...existing.filter((e) => typeof e === 'string'), absPath]
  let serialized: string
  if (originalText === null) {
    serialized = `${JSON.stringify({ trustedFolders: next }, null, 2)}\n`
  } else {
    const canAppendInPlace =
      Array.isArray(config.trustedFolders) &&
      config.trustedFolders.every((entry) => typeof entry === 'string')
    const formattingOptions = { insertSpaces: true, tabSize: 2 }
    const edits = canAppendInPlace
      ? modify(originalText, ['trustedFolders', -1], absPath, {
          formattingOptions,
          isArrayInsertion: true
        })
      : modify(originalText, ['trustedFolders'], next, { formattingOptions })
    const edited = applyEdits(originalText, edits)
    serialized = edited.endsWith('\n') ? edited : `${edited}\n`
  }
  if (!existsSync(configDir)) {
    mkdirSync(configDir, { recursive: true })
  }
  // Copilot tokens require owner-only permissions, including on shared SSH hosts.
  writeFileAtomically(configPath, serialized, { mode: 0o600 })
}

/**
 * Antigravity trust is exact-path; parent entries do not cover new child workspaces.
 * `guestPath` is the path a WSL agent sees, which this host cannot canonicalize.
 */
export function markAntigravityWorkspaceTrusted(
  workspacePath: string,
  home: string,
  guestPath?: string
): void {
  const absPath = guestPath ?? canonicalize(workspacePath)
  const configDir = join(home, '.gemini', 'antigravity-cli')
  const configPath = join(configDir, 'settings.json')
  let config: Record<string, unknown> = {}
  try {
    if (existsSync(configPath)) {
      const parsed = parseJsonWithoutByteOrderMark(readFileSync(configPath, 'utf-8'))
      if (parsed && typeof parsed === 'object') {
        config = parsed as Record<string, unknown>
      }
    }
  } catch {
    // Preserve corrupt user settings; the agent can repair them after manual trust approval.
    return
  }
  const existing = Array.isArray(config.trustedWorkspaces) ? config.trustedWorkspaces : []
  const normalizedExisting = existing.map((entry) =>
    typeof entry === 'string' ? canonicalize(entry) : null
  )
  if (normalizedExisting.includes(absPath)) {
    return
  }
  config.trustedWorkspaces = [...existing.filter((e) => typeof e === 'string'), absPath]
  if (!existsSync(configDir)) {
    mkdirSync(configDir, { recursive: true, mode: 0o700 })
  }
  writeFileAtomically(configPath, `${JSON.stringify(config, null, 2)}\n`)
  recordOrcaCreatedAntigravityTrust(configPath, workspacePath, absPath)
}

/** Kimi Code 2.3.1 keeps one exact-folder record per cwd (workspaceTrust/trustRecord.ts). */
export function markKimiWorkspaceTrusted(workspacePath: string, kimiHome: string): void {
  // Kimi keys on process.cwd(): physical on POSIX, the spawn path as given on Windows.
  const root = process.platform === 'win32' ? resolve(workspacePath) : canonicalize(workspacePath)
  const trustFile = join(kimiHome, 'workspace-trust', kimiWorkspaceTrustKey(root))
  if (existsSync(trustFile)) {
    return
  }
  mkdirSync(dirname(trustFile), { recursive: true, mode: 0o700 })
  writeFileAtomically(trustFile, JSON.stringify({ root, trustedAt: Date.now() }), { mode: 0o600 })
}

/** Mirrors Kimi's trustKey: canonicalWorkspaceRoot then encodeWorkDirKey (workdir-slug.ts). */
function kimiWorkspaceTrustKey(root: string): string {
  const slashed = root.replaceAll('\\', '/')
  const trimmed = slashed.replace(/\/+$/, '')
  const normalized = /^(?:[A-Za-z]:\/|\/\/)/.test(slashed) ? trimmed.toLowerCase() : trimmed
  const slug = (normalized.split('/').pop() ?? '')
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 40)
    .replaceAll(/^-+|-+$/g, '')
  const name = slug === '' || slug === '.' || slug === '..' ? 'workspace' : slug
  const hash = createHash('sha256').update(normalized).digest('hex').slice(0, 12)
  return `wd_${name}_${hash}`
}

/**
 * Mistral Vibe stores trust as two path lists in `$VIBE_HOME/trusted_folders.toml`
 * (core/trusted_folders.py); a path in `untrusted` is refused even after a later trust write, so the
 * entry has to be moved between the lists the way Vibe's own `trust()` does.
 */
export async function markMistralVibeWorkspaceTrusted(
  workspacePath: string,
  env: Record<string, string | undefined>,
  home: string
): Promise<void> {
  const directory = await vibeHome(env.VIBE_HOME, home, workspacePath)
  const trustFile = join(directory, 'trusted_folders.toml')
  const entry = await realpathOrSelf(workspacePath)
  // A concurrent save invalidates both lists. Re-read once before leaving the decision to Vibe.
  for (let attempt = 0; attempt < 2; attempt++) {
    const text = await readAgentConfigText(trustFile)
    const lists = parseVibeTrustLists(text)
    if (!lists || (lists.trusted.includes(entry) && !lists.untrusted.includes(entry))) {
      return
    }
    const trusted = [...lists.trusted.filter((path) => path !== entry), entry]
    const untrusted = lists.untrusted.filter((path) => path !== entry)
    if (text === null) {
      await mkdir(directory, { recursive: true, mode: 0o700 })
    }
    try {
      if (await publishPrivateAgentConfig(trustFile, stringifyToml({ trusted, untrusted }), text)) {
        return
      }
    } catch (error) {
      if (!isHardLinkUnsupported(error)) {
        throw error
      }
      return
    }
  }
}

/** Resolve symlinks before consuming a following '..', even for a path starting with '~'. */
async function vibeHome(raw: string | undefined, home: string, start: string): Promise<string> {
  if (!raw) {
    return join(home, '.vibe')
  }
  const separator = process.platform === 'win32' ? /[\\/]+/ : /\/+/
  const [first, ...rest] = raw.split(separator)
  const root = parsePath(raw).root
  const base = first === '~' ? home : root || start
  const segments = first === '~' ? rest : raw.slice(root.length).split(separator)
  let current = await realpathOrSelf(base)
  for (const segment of segments) {
    if (!segment || segment === '.') {
      continue
    }
    current = segment === '..' ? dirname(current) : await realpathOrSelf(join(current, segment))
  }
  return current
}

async function realpathOrSelf(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    return resolve(path)
  }
}

type VibeTrustLists = { trusted: string[]; untrusted: string[] }

function parseVibeTrustLists(text: string | null): VibeTrustLists | null {
  if (text === null) {
    return { trusted: [], untrusted: [] }
  }
  let parsed: unknown
  try {
    parsed = parseToml(text)
  } catch {
    return null
  }
  const lists: string[][] = []
  for (const name of ['trusted', 'untrusted']) {
    const value = isPlainObject(parsed) ? parsed[name] : undefined
    if (value === undefined) {
      lists.push([])
      continue
    }
    if (!Array.isArray(value) || !value.every((path) => typeof path === 'string')) {
      return null
    }
    lists.push(value)
  }
  return { trusted: lists[0], untrusted: lists[1] }
}

/** Lock configs in hook-installer order: managed runtime home before system home. */
export function markCodexProjectTrusted(
  workspacePath: string,
  configFiles: readonly string[]
): Promise<void> {
  // Serialize with hook installs so their capture/restore cannot overwrite the trust grant (#16441).
  const write = configFiles.reduceRight<() => Promise<void>>(
    (inner, configFile) => () => runExclusivelyForCodexTrustConfig(configFile, inner),
    () => grantCodexProjectTrustOffMain(configFiles, workspacePath)
  )
  return write()
}
