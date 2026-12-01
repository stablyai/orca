import { randomBytes } from 'node:crypto'

/**
 * A peer's request ids carry its own scope: an agent kept running from an earlier app still answers
 * that app's requests, and those answers must never settle this app's.
 */
export function jsonlRpcIdScope(): string {
  return randomBytes(4).toString('hex')
}

export const jsonlRpcRequestId = (scope: string, serial: number): string =>
  `orca-${scope}-${serial}`

export const jsonlRpcOptionalRequestId = (scope: string, serial: number): string =>
  `orca-optional-${scope}-${serial}`

/** A dialect's own idless-by-transport sends (Pi's prompts), apart from the peer's request ids. */
export const jsonlRpcSendId = (scope: string, serial: number): string => `orca-${scope}-s${serial}`

export function isJsonlRpcIdInScope(scope: string, id: unknown): boolean {
  return (
    typeof id === 'string' &&
    (id.startsWith(`orca-${scope}-`) || id.startsWith(`orca-optional-${scope}-`))
  )
}

/** A reply line to one of this scope's requests; Pi writes a reply's id before anything else. */
export function isJsonlRpcReplyInScope(scope: string, line: string): boolean {
  return (
    line.startsWith(`{"id":"orca-${scope}-`) || line.startsWith(`{"id":"orca-optional-${scope}-`)
  )
}
