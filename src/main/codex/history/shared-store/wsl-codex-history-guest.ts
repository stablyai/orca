import { WSL_CODEX_ACCOUNT_HISTORY_HELPER_FILENAME } from '../../../../shared/remote-runtime/orcad-distribution/remote-bundle-artifacts'
import { opendir } from 'node:fs/promises'
import { posix } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { toWindowsWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { assertWslUncPathRunning } from '../../../wsl/filesystem/wsl-unc-access-gate'
import {
  WslGuestProcessError,
  type runCancellableWslGuestNodeHelper
} from '../../../wsl/execution/wsl-guest-node-helper'

export type WslHistoryStore = { distro: string; storeHome: string }
export type WslHistoryHelperOutput = {
  result: string
  pending: string[]
  pendingIncomplete: boolean
}
export type WslHistoryGuestDependencies = {
  runCancellableHelper: typeof runCancellableWslGuestNodeHelper
  requireRunning: (distro: string) => Promise<void>
  hasMarkers: (target: WslHistoryStore) => Promise<boolean>
}

/** Retries only a launch pass whose missing executable could not have run any guest work. */
export async function runWslAccountHistoryPass(
  target: WslHistoryStore,
  dependencies: WslHistoryGuestDependencies,
  mode: 'share' | 'unshare',
  accountHome: string,
  signal: AbortSignal
): Promise<string> {
  const args = { ...historyGuestArgs(target, dependencies, mode, accountHome), signal }
  const run = async (): Promise<string> => (await dependencies.runCancellableHelper(args)).result
  try {
    return await run()
  } catch (error) {
    if (!(error instanceof WslGuestProcessError) || error.code !== 127 || error.timedOut) {
      throw error
    }
    signal.throwIfAborted()
    return run()
  }
}

const HELPER_TIMEOUT_MS = 10 * 60_000
const HELPER_MAX_OUTPUT_BYTES = 64 * 1024 * 1024

/** Avoid starting pinned Node merely to discover an empty or absent guest marker directory. */
export async function hasWslHistoryMarkers(target: WslHistoryStore): Promise<boolean> {
  const path = toWindowsWslUncPath(
    posix.join(posix.dirname(target.storeHome), '.local/share/orca/codex-index-pending'),
    target.distro
  )
  await assertWslUncPathRunning(path)
  const dir = await opendir(path).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
  if (!dir) {
    return false
  }
  try {
    return (await dir.read()) !== null
  } finally {
    await dir.close()
  }
}

export function historyGuestArgs(
  target: WslHistoryStore,
  dependencies: WslHistoryGuestDependencies,
  mode: string,
  home: string = target.storeHome
) {
  return {
    distro: target.distro,
    helperFilename: WSL_CODEX_ACCOUNT_HISTORY_HELPER_FILENAME,
    helperLabel: 'Codex account history',
    helperArgs: [mode, home, target.storeHome],
    timeoutMs: HELPER_TIMEOUT_MS,
    maxOutputBytes: HELPER_MAX_OUTPUT_BYTES,
    requireRunning: () => dependencies.requireRunning(target.distro)
  }
}

/** A missing final summary indicates the marker list may have been clipped. */
export function parseHistoryGuestOutput(stdout: string): WslHistoryHelperOutput | null {
  const lines = stdout.split(/\r?\n/)
  try {
    const summary: unknown = JSON.parse(lines.at(-1) ?? '')
    if (
      summary &&
      typeof summary === 'object' &&
      'result' in summary &&
      typeof summary.result === 'string'
    ) {
      return {
        result: summary.result,
        pendingIncomplete: 'pendingIncomplete' in summary && summary.pendingIncomplete === true,
        pending: lines.slice(0, -1).filter((line) => line.startsWith('rollout-'))
      }
    }
  } catch {
    return null
  }
  return null
}
