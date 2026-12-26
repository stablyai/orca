import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { lstat, mkdir, readFile, readlink, realpath, rename, writeFile } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { writeCanonicalOpenCodePluginAtomically } from '../../../shared/agent-launch/plugins/opencode/opencode-plugin-atomic-write'
import { editJsoncPath } from '../../../shared/json/jsonc-edit'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import {
  parseJsonWithoutByteOrderMark,
  splitByteOrderMark
} from '../../../shared/text/byte-order-mark'
import { writeFileAtomically } from '../../filesystem/atomic-file-publication'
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
  const copilotHome = readEnvironmentVariable(env ?? {}, 'COPILOT_HOME')?.trim()
  const configDir = copilotHome && isAbsolute(copilotHome) ? copilotHome : join(home, '.copilot')
  const configPath = join(configDir, 'config.json')
  let originalText: string | null = null
  let config: Record<string, unknown> = {}
  try {
    const raw = readFileSync(configPath, 'utf-8')
    const { text } = splitByteOrderMark(raw)
    const errors: ParseError[] = []
    const parsed: unknown = parseJsonc(text, errors, { allowTrailingComma: true })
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
    const edited = canAppendInPlace
      ? editJsoncPath(originalText, ['trustedFolders', -1], absPath, { isArrayInsertion: true })
      : editJsoncPath(originalText, ['trustedFolders'], next)
    serialized = edited.endsWith('\n') ? edited : `${edited}\n`
  }
  if (!existsSync(configDir)) {
    mkdirSync(configDir, { recursive: true })
  }
  // Copilot tokens require owner-only permissions, including on shared SSH hosts.
  writeCanonicalOpenCodePluginAtomically(configPath, serialized, undefined, 0o600)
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
  writeCanonicalOpenCodePluginAtomically(configPath, `${JSON.stringify(config, null, 2)}\n`)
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

/** freehand's trust key for a folder: its `git rev-parse --show-toplevel`, else the folder itself. */
export async function resolveFreehandTrustRoot(workspacePath: string): Promise<string> {
  const folder = await realpath(workspacePath).catch(() => resolve(workspacePath))
  const git = await runProcess({
    program: 'git',
    args: ['rev-parse', '--show-toplevel'],
    cwd: folder,
    timeoutMs: 5_000
  }).catch(() => null)
  const root = git?.code === 0 ? git.stdout.trim() : ''
  return root || folder
}

/** A symlinked config.json keeps its link: the write lands on the file the link points at. */
async function freehandConfigTarget(configPath: string): Promise<string> {
  try {
    const info = await lstat(configPath)
    if (!info.isSymbolicLink()) {
      return configPath
    }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return configPath
    }
    throw error
  }
  try {
    return await realpath(configPath)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
  const seen = new Set<string>([configPath])
  let current = configPath
  for (let depth = 0; depth < 40; depth += 1) {
    let link: string
    try {
      link = await readlink(current)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return current
      }
      throw error
    }
    const parent = await realpath(dirname(current)).catch(() => dirname(current))
    const next = resolve(parent, link)
    if (seen.has(next)) {
      throw new Error(`Symbolic link loop resolving Freehand config ${configPath}`)
    }
    seen.add(next)
    current = next
    try {
      if (!(await lstat(current)).isSymbolicLink()) {
        return current
      }
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return current
      }
      throw error
    }
  }
  throw new Error(`Too many levels of symbolic links resolving Freehand config ${configPath}`)
}

const freehandConfigQueues = new Map<string, Promise<void>>()

/** Serializes read–modify–write cycles per config file, so two grants cannot drop one another. */
function queueFreehandConfigWrite<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = freehandConfigQueues.get(key) ?? Promise.resolve()
  const result = previous.then(work, work)
  const settled = result.then(
    () => undefined,
    () => undefined
  )
  freehandConfigQueues.set(key, settled)
  void settled.then(() => {
    if (freehandConfigQueues.get(key) === settled) {
      freehandConfigQueues.delete(key)
    }
  })
  return result
}

/** freehand records trust per repository root, under `projects` in $FREEHAND_HOME/config.json. */
export function markFreehandWorkspaceTrusted(
  freehandHome: string,
  trustRoot: string
): Promise<void> {
  return freehandConfigTarget(join(freehandHome, 'config.json')).then((target) =>
    queueFreehandConfigWrite(target, () => grantFreehandTrust(target, trustRoot))
  )
}

async function grantFreehandTrust(configPath: string, trustRoot: string): Promise<void> {
  let originalText: string | null = null
  let config: Record<string, unknown> = {}
  try {
    const raw = await readFile(configPath, 'utf-8')
    const { text } = splitByteOrderMark(raw)
    const errors: ParseError[] = []
    const parsed: unknown = parseJsonc(text, errors, { allowTrailingComma: true })
    if (errors.length > 0 || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      console.warn(`[agent-trust] skipping unparseable Freehand config at ${configPath}`)
      return
    }
    originalText = raw
    config = Object.fromEntries(Object.entries(parsed))
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
      console.warn(
        `[agent-trust] skipping unreadable Freehand config at ${configPath}${code ? ` (${code})` : ''}`
      )
      return
    }
  }
  const existing = config.projects
  const projects =
    existing && typeof existing === 'object' && !Array.isArray(existing)
      ? Object.fromEntries(Object.entries(existing))
      : {}
  if (projects[trustRoot] === 'trusted') {
    return
  }
  projects[trustRoot] = 'trusted'
  let serialized: string
  if (originalText === null) {
    serialized = `${JSON.stringify({ projects }, null, 2)}\n`
  } else {
    const edited = editJsoncPath(originalText, ['projects'], projects)
    serialized = edited.endsWith('\n') ? edited : `${edited}\n`
  }
  await mkdir(dirname(configPath), { recursive: true, mode: 0o700 })
  const staged = `${configPath}.${randomUUID()}`
  await writeFile(staged, serialized, { mode: 0o600 })
  await rename(staged, configPath)
}

/** Lock configs in hook-installer order: managed runtime home before system home. */
export function markCodexProjectTrusted(
  workspacePath: string,
  configFiles: readonly string[],
  directoryId?: string
): Promise<void> {
  // Serialize with hook installs so their capture/restore cannot overwrite the trust grant (#16441).
  const write = configFiles.reduceRight<() => Promise<void>>(
    (inner, configFile) => () => runExclusivelyForCodexTrustConfig(configFile, inner),
    () => grantCodexProjectTrustOffMain(configFiles, workspacePath, directoryId)
  )
  return write()
}
