import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { mkdir, readFile, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { applyEdits, modify, parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { writeFileAtomically } from '../../filesystem/atomic-file-publication'
import {
  durableWriteTempPath,
  writeFileDurableIfCurrent
} from '../../filesystem/durable-file-write'
import { grantCodexProjectTrustOffMain } from '../../codex/trust/project-trust/codex-project-trust-worker-client'
import { runExclusivelyForCodexTrustConfig } from '../../codex/trust/toml/codex-trust-config-mutation-queue'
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

// Why a few rounds: agy may save settings.json while a grant is in flight; each round re-reads it.
const ANTIGRAVITY_TRUST_WRITE_ATTEMPTS = 3

type AntigravitySettingsSnapshot = { text: string | null; config: Record<string, unknown> }

const readTextIfPresent = (path: string): Promise<string | null> =>
  readFile(path, 'utf-8').catch((error: unknown) =>
    isDefinitiveAbsence(error) ? null : Promise.reject(error)
  )

/** Null when the file is unreadable or not a JSON object: agy and the user own repairing it. */
async function readAntigravitySettings(
  configPath: string
): Promise<AntigravitySettingsSnapshot | null> {
  try {
    const text = await readTextIfPresent(configPath)
    if (text === null) {
      return { text, config: {} }
    }
    const parsed: unknown = parseJsonWithoutByteOrderMark(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? { text, config: Object.fromEntries(Object.entries(parsed)) }
      : null
  } catch {
    return null
  }
}

/** agy compares realpaths, including macOS /tmp symlinks; a missing path compares as given. */
const canonicalizeAsync = (path: string): Promise<string> => realpath(path).catch(() => path)

async function antigravitySettingsTrusts(
  snapshot: AntigravitySettingsSnapshot | null,
  absPath: string
): Promise<boolean> {
  const trusted = snapshot?.config.trustedWorkspaces
  if (!Array.isArray(trusted)) {
    return false
  }
  const entries = trusted.filter((entry): entry is string => typeof entry === 'string')
  return (await Promise.all(entries.map(canonicalizeAsync))).includes(absPath)
}

/**
 * Appends `absPath` to `trustedWorkspaces` unless an entry already resolves to it. Publishes only
 * over the bytes it read, so a save by agy in between is re-read instead of overwritten.
 * Returns whether this call added the entry.
 */
async function appendAntigravityTrustedWorkspace(
  configPath: string,
  absPath: string,
  mode?: number
): Promise<boolean> {
  for (let attempt = 0; attempt < ANTIGRAVITY_TRUST_WRITE_ATTEMPTS; attempt++) {
    const snapshot = await readAntigravitySettings(configPath)
    if (!snapshot || (await antigravitySettingsTrusts(snapshot, absPath))) {
      return false
    }
    const existing = Array.isArray(snapshot.config.trustedWorkspaces)
      ? snapshot.config.trustedWorkspaces
      : []
    const next = {
      ...snapshot.config,
      trustedWorkspaces: [...existing.filter((entry) => typeof entry === 'string'), absPath]
    }
    await mkdir(dirname(configPath), { recursive: true, mode: 0o700 })
    const published = await writeFileDurableIfCurrent(
      durableWriteTempPath(configPath),
      configPath,
      `${JSON.stringify(next, null, 2)}\n`,
      async () => (await readTextIfPresent(configPath)) === snapshot.text,
      mode
    )
    if (published) {
      return true
    }
  }
  console.warn(`[agent-trust] ${configPath} kept changing; leaving Antigravity trust to agy`)
  return false
}

/**
 * Antigravity trust is exact-path; parent entries do not cover new child workspaces.
 * `guestPath` is the path a WSL agent sees, which this host cannot canonicalize.
 */
export async function markAntigravityWorkspaceTrusted(
  workspacePath: string,
  home: string,
  guestPath?: string
): Promise<void> {
  const absPath = guestPath ?? (await canonicalizeAsync(workspacePath))
  const configPath = antigravityHostSettingsPath(home)
  if (await appendAntigravityTrustedWorkspace(configPath, absPath)) {
    recordOrcaCreatedAntigravityTrust(configPath, workspacePath, absPath)
  }
}

export function antigravityHostSettingsPath(home: string): string {
  return join(home, '.gemini', 'antigravity-cli', 'settings.json')
}

/**
 * Mirrors the host's trust for `workspacePath` into a chat's own settings copy, which agy reads
 * instead of the host's. The copy is rebuilt from its source before every launch, so a host
 * revocation drops the mirrored entry too; it is never recorded as an entry Orca created.
 */
export async function mirrorAntigravityHostWorkspaceTrust(
  hostSettingsPath: string,
  chatSettingsPath: string,
  workspacePath: string
): Promise<void> {
  const absPath = await canonicalizeAsync(workspacePath)
  if (await antigravitySettingsTrusts(await readAntigravitySettings(hostSettingsPath), absPath)) {
    // The chat's copy holds its credentials' settings, so only its owner reads it.
    await appendAntigravityTrustedWorkspace(chatSettingsPath, absPath, 0o600)
  }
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
