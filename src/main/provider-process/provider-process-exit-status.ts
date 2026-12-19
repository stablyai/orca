import type { ProviderProcessExit } from './managed-provider-process'
import { findInErrorChain } from './provider-error-chain'
import { isWindowsNoMemoryExitCode } from '../../shared/shell/launch/windows-path-budget'

/** Retain missing wait status through adapter errors without inventing a CLI outcome. */
export function withLostProviderOutcome<T extends Error>(
  error: T,
  status: { readonly outcomeLost?: boolean } | null | undefined
): T {
  return status?.outcomeLost ? Object.assign(error, { providerOutcomeLost: true }) : error
}

export function providerOutcomeLost(error: unknown): boolean {
  return (
    findInErrorChain(error, (inner) =>
      'providerOutcomeLost' in inner && inner.providerOutcomeLost === true ? true : undefined
    ) === true
  )
}

/** How a provider process ended, e.g. `(signal SIGTERM)` or `(code 1)`; empty when nothing was observed. */
export function providerExitStatusText(
  exit: ProviderProcessExit | null,
  platform: NodeJS.Platform = process.platform
): string {
  if (!exit) {
    return ''
  }
  if (exit.signal !== null) {
    return `(signal ${exit.signal})`
  }
  if (exit.code !== null) {
    if (platform === 'win32' && isWindowsNoMemoryExitCode(exit.code)) {
      return `(code ${exit.code} / 0xC0000017 — Windows process initialization failed, often caused by an overly long PATH)`
    }
    return `(code ${exit.code})`
  }
  if (!exit.ownerLost) {
    return ''
  }
  // The owner can't say why it ended; a whole-scope SIGKILL (systemd-oomd) is the usual cause.
  const linux =
    platform === 'linux' ? '; on Linux, systemd-oomd does this under memory pressure' : ''
  return `(no exit status: the Orca process that reports it ended without doing so, as when both are killed from outside Orca${linux})`
}
