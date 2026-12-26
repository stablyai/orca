// Security boundary: auto-approve Antigravity Approve-for-me (auto) sandbox-bypass escalations only
// for a single, shell-safe worker orchestration CLI command on an active worker dispatch.
import { readdir } from 'node:fs/promises'
import { posix, resolve, win32 } from 'node:path'
import type { RequestPermissionRequest } from '../generated/acp-protocol.generated'
import { tokenizeSimpleCommand } from './acp-simple-command-tokenizer'

const BARE_ORCA_LAUNCHER_POSIX = /^orca(?:-dev|-ide)?$/
const BARE_ORCA_LAUNCHER_WIN32 = /^orca(?:-dev|-ide)?(?:\.exe)?$/i

const COMMAND_INPUT_KEYS = ['CommandLine', 'command_line', 'commandLine', 'command'] as const
const CWD_INPUT_KEYS = ['Cwd', 'WorkingDirectory', 'working_dir', 'workingDir', 'cwd'] as const

type SubcommandFlags = {
  readonly valueFlags: ReadonlySet<string>
  readonly booleanFlags: ReadonlySet<string>
}

const flags = (value: string, bool = 'json'): SubcommandFlags => ({
  valueFlags: new Set(value.split(' ')),
  booleanFlags: new Set(bool.split(' '))
})

// Closed worker orchestration surface (excludes --to, --on, --on-client, --chat, --item, --file,
// --body-file, --note-file, --payload, --run, --status, --ack, --pairing-code, --environment).
const ALLOWED_WORKER_ORCHESTRATION_SUBCOMMANDS: Readonly<Record<string, SubcommandFlags>> = {
  send: flags(
    'from subject body type priority thread-id task-id dispatch-id outcome files-modified report-path phase retry-request'
  ),
  ask: flags(
    'from question resume options timeout-ms dispatch-capability retry-request',
    'json wait'
  ),
  reply: flags('id body from retry-request'),
  'task-update': flags('note from dispatch-capability retry-request'),
  check: flags(
    'terminal dispatch types timeout-ms retry-request',
    'json unread peek all format wait'
  ),
  brief: flags('dispatch')
}

const DEFAULT_WINDOWS_EXECUTABLE_EXTS =
  '.com .exe .bat .cmd .vbs .vbe .js .jse .wsf .wsh .msc .ps1'.split(' ')

export type ParsedAntigravityWorkerOrchestrationCommand =
  | { kind: 'ready' }
  | { kind: 'check-windows-cwd'; stem: string; directories: readonly string[] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readConsistentStringField(
  rawInput: Record<string, unknown>,
  keys: readonly string[],
  required: boolean
): string | null | undefined {
  let found: string | undefined
  for (const key of keys) {
    if (!(key in rawInput) || rawInput[key] === undefined) {
      continue
    }
    const value = rawInput[key]
    if (typeof value !== 'string') {
      return null
    }
    if (found !== undefined && found !== value) {
      return null
    }
    found = value
  }
  if (found === undefined) {
    return required ? null : undefined
  }
  return found
}

/** Fail-closed: only auto-approve confirmed `agy` Auto-mode default_fallback escalations (never explicit ask/hook/policy triggers or unannotated requests). */
export function isAntigravityAutoReviewEscalation(request: RequestPermissionRequest): boolean {
  const meta = request._meta
  if (!isRecord(meta) || !isRecord(meta.antigravity) || !isRecord(meta.antigravity.autoReview)) {
    return false
  }
  const { autoReview } = meta.antigravity
  if (autoReview.mode !== 'auto' || autoReview.decision !== 'escalated') {
    return false
  }
  return isRecord(autoReview.trigger) && autoReview.trigger.type === 'default_fallback'
}

function canonicalAbsolutePath(filePath: string, platform: NodeJS.Platform): string | null {
  const pathOps = platform === 'win32' ? win32 : posix
  if (
    !filePath ||
    filePath.includes('\0') ||
    filePath.split(/[\\/]/).includes('..') ||
    !pathOps.isAbsolute(filePath)
  ) {
    return null
  }
  const normalized = pathOps.normalize(filePath)
  return platform === 'win32' ? normalized.toLowerCase() : normalized
}

function expectedBareStem(
  orcaCliCommand: string | undefined,
  platform: NodeJS.Platform
): string | null {
  if (!orcaCliCommand) {
    return null
  }
  const pathOps = platform === 'win32' ? win32 : posix
  const base = pathOps.basename(orcaCliCommand)
  const stem = platform === 'win32' ? base.toLowerCase().replace(/\.(?:exe|cmd|bat)$/i, '') : base
  return BARE_ORCA_LAUNCHER_POSIX.test(stem) ? stem : null
}

function matchesPinnedBareStem(
  stem: string,
  pinnedStem: string,
  platform: NodeJS.Platform
): boolean {
  if (stem === pinnedStem) {
    return true
  }
  // Packaged Linux desktops pin ORCA_CLI_COMMAND to `<shim>/orca` while worker prompts run `orca-ide`.
  return platform === 'linux' && pinnedStem === 'orca' && stem === 'orca-ide'
}

function matchOrcaLauncher(
  token: string,
  orcaCliCommand: string | undefined,
  platform: NodeJS.Platform
): { kind: 'bare'; stem: string } | { kind: 'exact' } | null {
  // Fail closed if this host did not resolve and pin ORCA_CLI_COMMAND (e.g. Linux shim setup failed).
  if (!orcaCliCommand) {
    return null
  }
  const pinnedStem = expectedBareStem(orcaCliCommand, platform)
  if (pinnedStem !== null) {
    if (platform === 'win32') {
      if (BARE_ORCA_LAUNCHER_WIN32.test(token)) {
        const hasExeSuffix = /\.exe$/i.test(token)
        // Reject explicit `.exe` when the host pinned a `.cmd`/`.bat` dev shim so PATH cannot bypass it.
        if (hasExeSuffix && !/\.exe$/i.test(win32.basename(orcaCliCommand))) {
          return null
        }
        const stem = hasExeSuffix ? token.toLowerCase().slice(0, -4) : token.toLowerCase()
        return matchesPinnedBareStem(stem, pinnedStem, platform) ? { kind: 'bare', stem } : null
      }
    } else if (BARE_ORCA_LAUNCHER_POSIX.test(token)) {
      return matchesPinnedBareStem(token, pinnedStem, platform)
        ? { kind: 'bare', stem: token }
        : null
    }
  }
  const actual = canonicalAbsolutePath(token, platform)
  const expected = canonicalAbsolutePath(orcaCliCommand, platform)
  return actual !== null && expected !== null && actual === expected ? { kind: 'exact' } : null
}

type ParsedWorkerArgv = {
  subcommandName: string
  flags: Map<string, string>
}

function validateWorkerOrchestrationArgv(args: readonly string[]): ParsedWorkerArgv | null {
  let index = 0
  let sawOrchestration = false
  let subcommandName: string | undefined
  let subcommand: SubcommandFlags | undefined
  const parsedFlags = new Map<string, string>()
  while (index < args.length && !subcommand) {
    const token = args[index]!
    if (token === '--json' || token === '--json=true' || token === '--json=false') {
      index += 1
      continue
    }
    if (token.startsWith('--')) {
      return null
    }
    if (!sawOrchestration) {
      if (token !== 'orchestration') {
        return null
      }
      sawOrchestration = true
      index += 1
      continue
    }
    if (!Object.hasOwn(ALLOWED_WORKER_ORCHESTRATION_SUBCOMMANDS, token)) {
      return null
    }
    subcommandName = token
    subcommand = ALLOWED_WORKER_ORCHESTRATION_SUBCOMMANDS[token]
    index += 1
  }
  if (!subcommand || !subcommandName) {
    return null
  }
  while (index < args.length) {
    const token = args[index]!
    if (!token.startsWith('--') || token.length <= 2) {
      return null
    }
    const eq = token.indexOf('=')
    const flag = eq === -1 ? token.slice(2) : token.slice(2, eq)
    const inlineValue = eq === -1 ? undefined : token.slice(eq + 1)
    if (subcommand.booleanFlags.has(flag)) {
      if (inlineValue !== undefined && inlineValue !== 'true' && inlineValue !== 'false') {
        return null
      }
      index += 1
      continue
    }
    if (subcommand.valueFlags.has(flag)) {
      if (inlineValue !== undefined) {
        if (parsedFlags.has(flag)) {
          return null
        }
        parsedFlags.set(flag, inlineValue)
        index += 1
        continue
      }
      const next = args[index + 1]
      if (next === undefined || next.startsWith('--') || parsedFlags.has(flag)) {
        return null
      }
      parsedFlags.set(flag, next)
      index += 2
      continue
    }
    return null
  }
  return { subcommandName, flags: parsedFlags }
}

function matchesActiveDispatch(
  parsed: ParsedWorkerArgv,
  activeDispatch: { dispatchId: string; sessionId?: string } | undefined
): boolean {
  if (!activeDispatch) {
    return true
  }
  const dispatchIdFlag = parsed.flags.get('dispatch-id')
  if (dispatchIdFlag !== undefined && dispatchIdFlag !== activeDispatch.dispatchId) {
    return false
  }
  const namedDispatch = parsed.flags.get('dispatch')
  if (
    namedDispatch !== undefined &&
    (parsed.subcommandName === 'brief' || parsed.subcommandName === 'check') &&
    namedDispatch !== activeDispatch.dispatchId
  ) {
    return false
  }
  const fromFlag = parsed.flags.get('from')
  if (
    activeDispatch.sessionId &&
    fromFlag !== undefined &&
    fromFlag.startsWith('orca_session_id:') &&
    fromFlag !== `orca_session_id:${activeDispatch.sessionId}`
  ) {
    return false
  }
  return true
}

// Reject UNC (`\\host\share`, `//host/share`) and device (`\\?\...`) paths before touching the filesystem.
const isUnsafeWindowsPath = (filePath: string): boolean => /^[\\/]{2}/.test(filePath)

/** Synchronous command check; returns a Windows cwd-shadowing probe descriptor only when needed. */
export function parseAllowedAntigravityWorkerOrchestrationCommand(
  request: RequestPermissionRequest,
  target: {
    cwd: string
    orcaCliCommand?: string
    platform?: NodeJS.Platform
    activeDispatch?: { dispatchId: string; sessionId?: string }
  }
): ParsedAntigravityWorkerOrchestrationCommand | null {
  if (request.toolCall.kind !== 'execute' || !isAntigravityAutoReviewEscalation(request)) {
    return null
  }
  const rawInput = request.toolCall.rawInput
  if (!isRecord(rawInput)) {
    return null
  }
  const command = readConsistentStringField(rawInput, COMMAND_INPUT_KEYS, true)
  const rawCwd = readConsistentStringField(rawInput, CWD_INPUT_KEYS, false)
  if (!command || rawCwd === null) {
    return null
  }
  const platform = target.platform ?? process.platform
  const tokens = tokenizeSimpleCommand(command, platform)
  if (!tokens || tokens.length < 3) {
    return null
  }
  const launcher = matchOrcaLauncher(tokens[0]!, target.orcaCliCommand, platform)
  const parsedArgv = validateWorkerOrchestrationArgv(tokens.slice(1))
  if (!launcher || !parsedArgv || !matchesActiveDispatch(parsedArgv, target.activeDispatch)) {
    return null
  }
  if (platform === 'win32' && launcher.kind === 'bare') {
    if (
      !target.cwd ||
      isUnsafeWindowsPath(target.cwd) ||
      (rawCwd !== undefined && isUnsafeWindowsPath(rawCwd))
    ) {
      return null
    }
    const effectiveCwd = rawCwd ? resolve(target.cwd, rawCwd) : target.cwd
    if (isUnsafeWindowsPath(effectiveCwd)) {
      return null
    }
    return {
      kind: 'check-windows-cwd',
      stem: launcher.stem,
      directories: [...new Set([target.cwd, effectiveCwd])]
    }
  }
  return { kind: 'ready' }
}

function windowsExecutableExtensions(childPathext?: string): ReadonlySet<string> {
  const exts = new Set(DEFAULT_WINDOWS_EXECUTABLE_EXTS)
  for (const source of [process.env.PATHEXT, childPathext]) {
    for (const raw of (source ?? '').split(';')) {
      const ext = raw.trim().toLowerCase()
      if (ext.startsWith('.') && ext.length > 1) {
        exts.add(ext)
      }
    }
  }
  return exts
}

/** Rejects bare Windows launchers when an executable `<stem><ext>` or `<stem>.exe<ext>` exists in cwd. */
export async function hasWindowsCwdShadowingLauncher(
  directories: readonly string[],
  stem: string,
  childPathext?: string
): Promise<boolean> {
  const lowerStem = stem.toLowerCase()
  const prefixes = [`${lowerStem}.`, `${lowerStem}.exe.`]
  const executableExts = windowsExecutableExtensions(childPathext)
  const checks = await Promise.all(
    directories.map(async (dir) => {
      try {
        const entries = await readdir(dir, { withFileTypes: true })
        return entries.some((entry) => {
          if (entry.isDirectory()) {
            return false
          }
          const lower = entry.name.toLowerCase()
          return prefixes.some(
            (prefix) =>
              lower.startsWith(prefix) && executableExts.has(lower.slice(prefix.length - 1))
          )
        })
      } catch {
        return true
      }
    })
  )
  return checks.some(Boolean)
}

/** True only when an Antigravity execute permission request runs one safe worker orchestration CLI command. */
export async function isAllowedAntigravityWorkerOrchestrationCommand(
  request: RequestPermissionRequest,
  target: {
    cwd: string
    orcaCliCommand?: string
    platform?: NodeJS.Platform
    pathext?: string
    activeDispatch?: { dispatchId: string; sessionId?: string }
  }
): Promise<boolean> {
  const parsed = parseAllowedAntigravityWorkerOrchestrationCommand(request, target)
  if (!parsed) {
    return false
  }
  return parsed.kind === 'check-windows-cwd'
    ? !(await hasWindowsCwdShadowingLauncher(parsed.directories, parsed.stem, target.pathext))
    : true
}
