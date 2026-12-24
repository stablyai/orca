import { runProcess } from '@orca/process-host'
import { buildWslExecArgs } from '../../../shared/shell/wsl/wsl-login-shell-command'
import { parseWslPath } from './unc-path-access'
import { wslExeFailure, wslExeProcessSpec } from '../execution/wsl-exe-process'
import { runAsWslUserAct } from './wsl-unc-access-gate'
import {
  containedBatchDeleteCommand,
  LAST_TARGET_ABSENT,
  rejectionFromWslDeleteStderr,
  type WslContainedDeleteTarget,
  type WslDeleteRejection
} from './wsl-contained-delete'

export class WslDeleteValidationError extends Error {
  constructor(
    readonly reason: WslDeleteRejection,
    message: string
  ) {
    super(message)
    this.name = 'WslDeleteValidationError'
  }
}

/** WSL has no Recycle Bin: delete inside the distro; return false for other paths so normal trash behavior survives. */
export async function tryDeleteWslUncPath(
  targetPath: string,
  options: { recursive?: boolean; approvedRoots?: readonly string[] } = {}
): Promise<boolean> {
  if (options.approvedRoots) {
    return tryDeleteWslUncPaths([
      {
        path: targetPath,
        recursive: options.recursive === true,
        approvedRoots: options.approvedRoots
      }
    ])
  }
  const info = parseWslPath(targetPath)
  if (!info) {
    return false
  }
  // A user's delete may start a stopped distro; as a user act, background reads stop trusting "stopped".
  await runAsWslUserAct(info.distro, () =>
    runWslDelete(info.distro, ['rm', options.recursive ? '-rf' : '-f', '--', info.linuxPath])
  )
  return true
}

/** Validate and delete a same-distro batch in one wsl.exe call; returns false only when no path is WSL. */
export async function tryDeleteWslUncPaths(
  items: readonly {
    path: string
    recursive: boolean
    approvedRoots: readonly string[]
    witnessOnly?: boolean
  }[],
  onLastTargetAbsent?: () => void
): Promise<boolean> {
  const targets = items.map((item) => ({ ...item, target: parseWslPath(item.path) }))
  const first = targets.find((item) => item.target !== null)?.target
  if (!first) {
    return false
  }
  const distroKey = first.distro.toLowerCase()
  const parsed: WslContainedDeleteTarget[] = []
  for (const { target, recursive, approvedRoots, witnessOnly } of targets) {
    if (!target || target.distro.toLowerCase() !== distroKey) {
      throw new WslDeleteValidationError(
        'path-outside-known-roots',
        'Refusing mixed or cross-distro WSL delete'
      )
    }
    parsed.push({ target, approvedRoots, recursive, ...(witnessOnly ? { witnessOnly: true } : {}) })
  }
  const command = containedBatchDeleteCommand(parsed, parseWslPath)
  if (!command) {
    throw new WslDeleteValidationError(
      'path-outside-known-roots',
      'Refusing WSL delete outside approved roots'
    )
  }
  const stderr = await runAsWslUserAct(first.distro, () => runWslDelete(first.distro, command))
  // Witnesses only authorize the batch. Its last removal is the session, after any companions.
  if (stderr.split(/\r?\n/).includes(LAST_TARGET_ABSENT)) {
    onLastTargetAbsent?.()
  }
  return true
}

async function runWslDelete(distro: string, command: string[]): Promise<string> {
  // Allow large-tree deletion time while bounding a wedged wsl.exe; the process spec supplies a stable host cwd.
  const result = await runProcess(wslExeProcessSpec(buildWslExecArgs(distro, command), 30000))
  const failure = wslExeFailure(result)
  if (failure) {
    throw wslDeleteError(failure, result.stderr)
  }
  return result.stderr
}

function wslDeleteError(failure: string, stderr: string): Error {
  const detail = stderr.trim()
  const rejection = rejectionFromWslDeleteStderr(stderr)
  if (rejection) {
    return new WslDeleteValidationError(rejection, `Refusing WSL delete: ${detail}`)
  }
  return new Error(`Failed to delete WSL path: ${detail || failure}`)
}
