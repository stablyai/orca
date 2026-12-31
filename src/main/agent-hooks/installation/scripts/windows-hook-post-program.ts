import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { monotonicNow } from '#shared/concurrency/deadline-settle-notifier'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import type { WindowsClaudeHookHelperCheckReason } from '#shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'
import { reportWindowsClaudeHookHelperProblem } from '../../../claude/hooks/windows-hook-helper-state'
import { windowsDiscovery } from '../../../worker-thread-child-process/windows-discovery'
import { WINDOWS_NATIVE_HOOK_POST_SUBDIR } from '../commands/windows-agent-hook-post-command'
import {
  resolveBundledWindowsNativeHookExecutable,
  WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME,
  WINDOWS_NATIVE_HOOK_HANDLED_EXIT_CODE
} from '../commands/windows-native-hook-executable'
import { getSharedManagedScriptPath } from './managed-hook-script-path'

const PROBE_TIMEOUT_MS = 3_000
const STALE_STAGE_MAX_AGE_MS = 60 * 60_000
const STAGE_PREFIX = '.post-'
const STAGE_DIR_PATTERN = /^\.post-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

let placement: Promise<void> | null = null

export const getWindowsHookPostProgramPath = (): string =>
  getSharedManagedScriptPath(
    join(WINDOWS_NATIVE_HOOK_POST_SUBDIR, WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME)
  )

async function probe(program: string): Promise<WindowsClaudeHookHelperCheckReason | null> {
  const startedAt = monotonicNow()
  try {
    const SystemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT
    const runner = windowsDiscovery?.runVersion ?? runProcess
    const out = await runner({
      program,
      args: ['post'],
      env: SystemRoot ? { SystemRoot } : {},
      input: '',
      timeoutMs: PROBE_TIMEOUT_MS,
      maxOutputBytes: 4_096,
      terminationBarrier: true
    })
    if (out.timedOut || monotonicNow() - startedAt > PROBE_TIMEOUT_MS) {
      return 'timeout'
    }
    return out.signal === null && out.code === WINDOWS_NATIVE_HOOK_HANDLED_EXIT_CODE
      ? null
      : 'bad_result'
  } catch (error) {
    if (monotonicNow() - startedAt >= PROBE_TIMEOUT_MS) {
      return 'timeout'
    }
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null
    return code === 'ENOENT'
      ? 'missing'
      : code === 'EACCES' || code === 'EPERM'
        ? 'denied'
        : 'failed_to_start'
  }
}

async function sweepStalePostStageDirs(hooksDir: string): Promise<void> {
  const names = await readdir(hooksDir).catch(() => [])
  const cutoff = Date.now() - STALE_STAGE_MAX_AGE_MS
  for (const name of names) {
    if (!STAGE_DIR_PATTERN.test(name)) {
      continue
    }
    const entryPath = join(hooksDir, name)
    const info = await lstat(entryPath).catch(() => null)
    if (info?.isDirectory() && info.mtimeMs < cutoff) {
      await rm(entryPath, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

async function runPlacement(isEnabled: () => boolean): Promise<'done' | 'cancelled'> {
  const source = resolveBundledWindowsNativeHookExecutable()
  const bytes = source ? await readFile(source).catch(() => null) : null
  if (!bytes) {
    return 'done'
  }
  const target = getWindowsHookPostProgramPath()
  const existing = await readFile(target).catch(() => null)
  const reject = async (reason: WindowsClaudeHookHelperCheckReason): Promise<void> => {
    reportWindowsClaudeHookHelperProblem(reason, 'post')
    if (!existing) {
      return
    }
    // Windows can keep a just-exited program locked; each retry spares a newer copy.
    const rmIfUnchanged = async (path: string): Promise<void> => {
      if ((await readFile(path)).equals(existing)) {
        await rm(path, { force: true })
      }
    }
    await removeTree(target, { rm: rmIfUnchanged }).catch(() => undefined)
  }
  if (!isEnabled()) {
    return 'cancelled'
  }
  if (existing?.equals(bytes)) {
    const problem = await probe(target)
    if (problem) {
      await reject(problem)
    }
    return 'done'
  }
  const hooksDir = dirname(dirname(target))
  await sweepStalePostStageDirs(hooksDir)
  if (!isEnabled()) {
    return 'cancelled'
  }
  const stageDir = join(hooksDir, `${STAGE_PREFIX}${randomUUID()}`)
  const staged = join(stageDir, WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME)
  try {
    try {
      await mkdir(stageDir, { recursive: true })
      await writeFile(staged, bytes)
    } catch {
      reportWindowsClaudeHookHelperProblem('copy_failed', 'post')
      return 'done'
    }
    if (!isEnabled()) {
      return 'cancelled'
    }
    const problem = await probe(staged)
    if (problem) {
      await reject(problem)
      return 'done'
    }
    if (!isEnabled()) {
      return 'cancelled'
    }
    try {
      await mkdir(dirname(target), { recursive: true })
      if (!isEnabled()) {
        return 'cancelled'
      }
      await renameFileWithWindowsRetryAsync(staged, target)
    } catch {
      reportWindowsClaudeHookHelperProblem('rename_failed', 'post')
    }
    return 'done'
  } finally {
    const removed = removeTree(stageDir).catch(() => undefined)
    // A cancelled run must not hold up the next one while it waits for a lock.
    if (isEnabled()) {
      await removed
    }
  }
}

export function placeWindowsHookPostProgram(isEnabled: () => boolean = () => true): Promise<void> {
  if (process.platform !== 'win32' || !isEnabled()) {
    return Promise.resolve()
  }
  if (!placement) {
    const run = runPlacement(isEnabled)
      .then((outcome) => {
        if (outcome === 'cancelled' && placement === run) {
          placement = null
        }
      })
      .catch(() => {
        if (placement === run) {
          placement = null
        }
      })
    placement = run
  }
  return placement
}

export const resetWindowsHookPostProgramForTesting = (): void => {
  placement = null
}
