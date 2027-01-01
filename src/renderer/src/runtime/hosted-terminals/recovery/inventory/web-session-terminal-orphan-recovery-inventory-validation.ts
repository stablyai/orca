import type { RuntimeTerminalListResultWithoutPreview } from '../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { isRecord } from '#shared/validation/record'
import { isStringArray } from '#shared/validation/string-array'

/** Accept only complete inventory envelopes; an incomplete answer cannot prove a PTY exited. */
export function isTerminalListResult(
  value: unknown
): value is RuntimeTerminalListResultWithoutPreview {
  if (
    !isRecord(value) ||
    !Array.isArray(value.terminals) ||
    typeof value.totalCount !== 'number' ||
    !Number.isFinite(value.totalCount) ||
    value.totalCount < 0 ||
    typeof value.truncated !== 'boolean'
  ) {
    return false
  }
  if (
    value.terminals.some(
      (terminal) => !isRecord(terminal) || typeof terminal.handle !== 'string' || !terminal.handle
    )
  ) {
    return false
  }
  const hostScope = value.hostScope
  if (
    hostScope !== undefined &&
    (!isRecord(hostScope) ||
      !isStringArray(hostScope.hostIds) ||
      !isStringArray(hostScope.omittedHostIds))
  ) {
    return false
  }
  const topologyRevisions = value.topologyRevisions
  return (
    topologyRevisions === undefined ||
    (isRecord(topologyRevisions) &&
      Object.values(topologyRevisions).every(
        (revision) => typeof revision === 'number' && Number.isFinite(revision) && revision >= 0
      ))
  )
}
