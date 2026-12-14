import type { ProviderProcessExit } from './managed-provider-process'
import { findInErrorChain } from './provider-error-chain'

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
    return `(code ${exit.code})`
  }
  if (!exit.ownerLost) {
    return ''
  }
  // systemd-oomd SIGKILLs every process in the agent's scope; the kernel's oom_kill count stays 0.
  const linux =
    platform === 'linux' ? '; on Linux, systemd-oomd does this under memory pressure' : ''
  return `(no exit status: killed from outside Orca along with the Orca process that reports its exit${linux})`
}
