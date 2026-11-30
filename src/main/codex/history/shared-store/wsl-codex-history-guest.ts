import { WSL_CODEX_ACCOUNT_HISTORY_HELPER_FILENAME } from '../../../../shared/remote-runtime/orcad-distribution/remote-bundle-artifacts'
import type {
  runCancellableWslGuestNodeHelper,
  runWslGuestNodeHelper
} from '../../../wsl/execution/wsl-guest-node-helper'

export type WslHistoryStore = { distro: string; storeHome: string }
export type WslHistoryHelperOutput = { result: string; pending: string[] }
export type WslHistoryGuestDependencies = {
  runHelper: typeof runWslGuestNodeHelper
  runCancellableHelper: typeof runCancellableWslGuestNodeHelper
  requireRunning: (distro: string) => Promise<void>
}

const HELPER_TIMEOUT_MS = 10 * 60_000
const HELPER_MAX_OUTPUT_BYTES = 64 * 1024 * 1024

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
        pending: lines.slice(0, -1).filter((line) => line.startsWith('rollout-'))
      }
    }
  } catch {
    return null
  }
  return null
}
