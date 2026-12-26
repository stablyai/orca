import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import type { WindowsClaudeHookHelperCheckReason } from '../../../../shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'
import { reportWindowsClaudeHookHelperProblem } from '../../../claude/hooks/windows-hook-helper-state'
import { WINDOWS_NATIVE_HOOK_POST_SUBDIR } from '../commands/windows-agent-hook-post-command'
import {
  resolveBundledWindowsNativeHookExecutable,
  WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME,
  WINDOWS_NATIVE_HOOK_HANDLED_EXIT_CODE
} from '../commands/windows-native-hook-executable'
import { getSharedManagedScriptPath } from './managed-hook-script-path'

let placement: Promise<void> | null = null

export const getWindowsHookPostProgramPath = (): string =>
  getSharedManagedScriptPath(
    join(WINDOWS_NATIVE_HOOK_POST_SUBDIR, WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME)
  )

async function probe(program: string): Promise<WindowsClaudeHookHelperCheckReason | null> {
  try {
    const SystemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT
    const out = await runProcess({
      program,
      args: ['post'],
      env: SystemRoot ? { SystemRoot } : {},
      input: '',
      timeoutMs: 3_000,
      maxOutputBytes: 4_096,
      terminationBarrier: true
    })
    return out.timedOut
      ? 'timeout'
      : out.signal === null && out.code === WINDOWS_NATIVE_HOOK_HANDLED_EXIT_CODE
        ? null
        : 'bad_result'
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null
    return code === 'ENOENT'
      ? 'missing'
      : code === 'EACCES' || code === 'EPERM'
        ? 'denied'
        : 'failed_to_start'
  }
}

async function runPlacement(): Promise<void> {
  const source = resolveBundledWindowsNativeHookExecutable()
  const bytes = source ? await readFile(source).catch(() => null) : null
  if (!bytes) {
    return
  }
  const target = getWindowsHookPostProgramPath()
  const existing = await readFile(target).catch(() => null)
  const reject = async (reason: WindowsClaudeHookHelperCheckReason): Promise<void> => {
    reportWindowsClaudeHookHelperProblem(reason)
    await rm(target, { force: true }).catch(() => undefined)
  }
  if (existing?.equals(bytes)) {
    const problem = await probe(target)
    if (problem) {
      await reject(problem)
    }
    return
  }
  const stageDir = join(dirname(dirname(target)), `.post-${randomUUID()}`)
  const staged = join(stageDir, WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME)
  try {
    await mkdir(stageDir, { recursive: true })
    await writeFile(staged, bytes)
    const problem = await probe(staged)
    if (problem) {
      await reject(problem)
      return
    }
    await mkdir(dirname(target), { recursive: true })
    await renameFileWithWindowsRetryAsync(staged, target).catch(() => undefined)
  } catch {
    // Busy or unstageable targets are retried on the next app start.
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

export const placeWindowsHookPostProgram = (): Promise<void> =>
  process.platform !== 'win32' ? Promise.resolve() : (placement ??= runPlacement())

export const resetWindowsHookPostProgramForTesting = (): void => {
  placement = null
}
