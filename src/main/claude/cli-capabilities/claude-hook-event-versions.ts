import {
  hasReachedAppVersion,
  isValidAppVersion
} from '../../../shared/app-lifecycle/identity/app-version'
import { runProcess } from '@orca/process-host'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { BoundedMap } from '#shared/collections/bounded-map'
import { BACKGROUND_PROBE_NO_INSTALL_ENV } from '../../lib/background-probe-no-install-env'
import { boundWindowsPathEnv } from '../../../shared/shell/launch/windows-path-budget'

// Unknown hook events make older CLIs reject all settings, including user hooks.
// Floors come from packed enums in __fixtures__/claude-hook-event-enums.json.
export const CLAUDE_HOOK_EVENT_FIRST_VERSIONS = {
  PreToolUse: '1.0.23',
  PostToolUse: '1.0.23',
  Stop: '1.0.31',
  SubagentStop: '1.0.41',
  UserPromptSubmit: '1.0.53',
  SessionStart: '1.0.62',
  SessionEnd: '1.0.85',
  SubagentStart: '2.0.43',
  PermissionRequest: '2.0.45',
  PostToolUseFailure: '2.0.56',
  TeammateIdle: '2.1.33',
  Elicitation: '2.1.63',
  ElicitationResult: '2.1.63',
  PostCompact: '2.1.76',
  StopFailure: '2.1.78',
  PostToolBatch: '2.1.118'
} as const

// Older CLIs reject the whole settings file on an unknown top-level key.
export const CLAUDE_STATUS_LINE_FIRST_VERSION = '1.0.64'

// Before this, a `theme` naming a custom theme is ignored, or (1.0.49 to 1.0.66) voids settings.json.
const CLAUDE_CUSTOM_THEME_FIRST_VERSION = '2.1.119'

// Exec-form hooks (`args`) spawn without a shell, so a spaced path needs no quoting.
const CLAUDE_HOOK_EXEC_FORM_FIRST_VERSION = '2.1.139'

// Async prompt hooks need `async` command hooks (fixed by 2.1.19) and a prompt_id on every event to order a late
// prompt; 2.1.280 is the oldest build with that id in Orca's recorded hook fixtures.
const CLAUDE_ASYNC_PROMPT_HOOK_FIRST_VERSION = '2.1.280'

// Earlier CLIs hold interrupts, messages and model switches behind a context usage check.
const CLAUDE_UNQUEUED_CONTEXT_CHECK_FIRST_VERSION = '2.1.304'

// A `next` message sent during compaction joins the first request after it; 2.1.337 (no 2.1.338
// shipped) holds it until that step's tools finish.
const CLAUDE_NEXT_JOINS_COMPACTED_REQUEST_FIRST_VERSION = '2.1.339'

// Earlier CLIs refuse `--resume` of a session that is still running in the background.
const CLAUDE_RESUMES_BACKGROUND_SESSION_FIRST_VERSION = '2.1.285'

// First CLI with CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS. It also has the OSC 7501
// waits (2.1.295) that stand in for a retired PermissionRequest hook.
const CLAUDE_PERMISSION_GUARD_SKIP_FIRST_VERSION = '2.1.311'

// Unknown versions get the core lifecycle/statusLine floor until a probe resolves their actual version.
export const UNRESOLVED_CLAUDE_VERSION = CLAUDE_STATUS_LINE_FIRST_VERSION

export type ClaudeHookEventName = keyof typeof CLAUDE_HOOK_EVENT_FIRST_VERSIONS

export function parseClaudeCliVersion(output: string | null | undefined): string | null {
  const version = output?.match(/\b\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?\b/)?.[0]
  return version && isValidAppVersion(version) ? version : null
}

// A launcher in Command (`npx claude`, `op run -- claude`) answers `--version` with its own
// version; only Claude's own `x.y.z (Claude Code)` line may pick the hook events.
export function parseClaudeCliVersionOutput(output: string | null | undefined): string | null {
  const version = output?.match(
    /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)[ \t]+\(Claude Code\)/i
  )?.[1]
  return version && isValidAppVersion(version) ? version : null
}

export function claudeVersionReaches(version: string | null | undefined, floor: string): boolean {
  const parsed = parseClaudeCliVersion(version)
  return parsed !== null && hasReachedAppVersion(parsed, floor)
}

function claudeKnowsSince(version: string | null | undefined, firstVersion: string): boolean {
  return hasReachedAppVersion(
    parseClaudeCliVersion(version) ?? UNRESOLVED_CLAUDE_VERSION,
    firstVersion
  )
}

export function claudeKnowsHookEvent(
  version: string | null | undefined,
  eventName: ClaudeHookEventName
): boolean {
  return claudeKnowsSince(version, CLAUDE_HOOK_EVENT_FIRST_VERSIONS[eventName])
}

export function claudeKnowsStatusLine(version: string | null | undefined): boolean {
  return claudeKnowsSince(version, CLAUDE_STATUS_LINE_FIRST_VERSION)
}

export function claudeLoadsCustomThemes(version: string | null | undefined): boolean {
  return claudeVersionReaches(version, CLAUDE_CUSTOM_THEME_FIRST_VERSION)
}

// Unknown versions keep the shell form because an older CLI ignores `args`.
export function claudeAcceptsExecFormHooks(version: string | null | undefined): boolean {
  return claudeVersionReaches(version, CLAUDE_HOOK_EXEC_FORM_FIRST_VERSION)
}

export function claudeRunsAsyncPromptHook(version: string | null | undefined): boolean {
  return claudeVersionReaches(version, CLAUDE_ASYNC_PROMPT_HOOK_FIRST_VERSION)
}

export function claudeHasPermissionGuardSkip(version: string | null | undefined): boolean {
  return claudeVersionReaches(version, CLAUDE_PERMISSION_GUARD_SKIP_FIRST_VERSION)
}

// Unknown versions never ask mid-turn, since an older CLI would queue the person's input behind it.
export function claudeChecksContextWithoutQueueing(version: string | null | undefined): boolean {
  return claudeVersionReaches(version, CLAUDE_UNQUEUED_CONTEXT_CHECK_FIRST_VERSION)
}

// Unknown versions steer with `now`, which reaches the model before any further tool step.
export function claudeNextJoinsCompactedRequest(version: string | null | undefined): boolean {
  return claudeVersionReaches(version, CLAUDE_NEXT_JOINS_COMPACTED_REQUEST_FIRST_VERSION)
}

// Unknown versions are assumed to refuse.
export function claudeResumesBackgroundSession(version: string | null | undefined): boolean {
  return claudeVersionReaches(version, CLAUDE_RESUMES_BACKGROUND_SESSION_FIRST_VERSION)
}

/** Probe with the launch cwd and env so version-manager shims select the same CLI. */
export async function probeClaudeCliVersion(
  executablePath: string,
  launch?: {
    cwd: string
    env: Record<string, string>
    timeoutMs?: number
    prefixArgs?: readonly string[]
  }
): Promise<string | null> {
  try {
    const pathKey = process.platform === 'win32' && process.env.Path !== undefined ? 'Path' : 'PATH'
    const executableDir = path.dirname(executablePath)
    const inheritedPath = process.env[pathKey]
    const probeEnv: NodeJS.ProcessEnv = launch?.env
      ? { ...launch.env, ...BACKGROUND_PROBE_NO_INSTALL_ENV }
      : {
          ...process.env,
          [pathKey]: inheritedPath
            ? `${executableDir}${path.delimiter}${inheritedPath}`
            : executableDir,
          ...BACKGROUND_PROBE_NO_INSTALL_ENV
        }
    boundWindowsPathEnv(probeEnv)
    const result = await runProcess({
      program: executablePath,
      args: [...(launch?.prefixArgs ?? []), '--version'],
      terminationBarrier: true,
      // Keep the sibling runtime on PATH for version-manager shims using /usr/bin/env node.
      env: probeEnv,
      ...(launch ? { cwd: launch.cwd } : {}),
      timeoutMs: launch?.timeoutMs ?? 5_000,
      maxOutputBytes: 4_096
    })
    return result.code === 0
      ? parseClaudeCliVersionOutput(`${result.stdout}\n${result.stderr}`)
      : null
  } catch {
    return null
  }
}

const RECENT_VERSION_MS = 5 * 60_000
const recentVersions = new BoundedMap<
  string,
  { at: number; stamp: string | null; value: Promise<string | null> }
>({ maxEntries: 32 })

async function executableStamp(executablePath: string): Promise<string | null> {
  if (!path.isAbsolute(executablePath)) {
    return null
  }
  try {
    const file = await stat(executablePath)
    return JSON.stringify([file.dev, file.ino, file.size, file.ctimeMs, file.mtimeMs])
  } catch {
    return null
  }
}

/** A CLI upgrade or downgrade can change which events Claude accepts at the same path. */
export async function probeClaudeHookVersion(executablePath: string) {
  const stamp = await executableStamp(executablePath)
  let recent = recentVersions.get(executablePath)
  if (!recent || recent.stamp !== stamp || Date.now() - recent.at > RECENT_VERSION_MS) {
    recent = { at: Date.now(), stamp, value: probeClaudeCliVersion(executablePath) }
    recentVersions.set(executablePath, recent)
  }
  const version = await recent.value
  if (!version && recentVersions.get(executablePath) === recent) {
    recentVersions.delete(executablePath)
  }
  return {
    version,
    current: async () =>
      !!version && stamp !== null && (await executableStamp(executablePath)) === stamp
  }
}

export async function probeRecentClaudeCliVersion(executablePath: string): Promise<string | null> {
  return (await probeClaudeHookVersion(executablePath)).version
}
