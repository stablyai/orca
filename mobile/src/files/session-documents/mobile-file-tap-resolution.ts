import type { RuntimeTerminalPathResolution } from '../../../../src/shared/terminal/runtime-terminal-file-path'
import { terminalArtifactPathResolve as fileTapPathResolve } from '../preview/mobile-file-preview-operations'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'

const FILE_TAP_TIMEOUT_PATTERN = /timed?\s*out|\bETIMEDOUT\b/i
const RAW_TRANSPORT_DETAIL_PATTERN =
  /\n|\bat \S+ \(|\(node:|\b[a-z]+_(error|not_found|failed)\b|\b[a-z]+\.[a-zA-Z]+\b/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function resolvedWorkspaceRootId(
  canOpenWorkspace: boolean,
  resolved: RuntimeTerminalPathResolution
): string | null {
  const worktreeId = resolved.worktree?.trim()
  return canOpenWorkspace && resolved.isDirectory && resolved.relativePath === '' && worktreeId
    ? worktreeId
    : null
}

export function fileTapTransportErrorMessage(error: unknown, pathText: string): string | undefined {
  const raw = (
    error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  ).trim()
  if (FILE_TAP_TIMEOUT_PATTERN.test(raw)) {
    return pathText ? `Timed out opening ${pathText}` : 'Timed out waiting for the host'
  }
  return !raw || RAW_TRANSPORT_DETAIL_PATTERN.test(raw) || raw.length > 160 ? undefined : raw
}

export function existingFileTapResolution(
  canOpenWorkspace: boolean,
  response: RpcResponse | null
): RuntimeTerminalPathResolution | null {
  const accepted = response ? fileTapPathResolve.interpret(response) : null
  if (!accepted?.accepted || !response?.ok || !isRecord(response.result)) {
    return null
  }
  const rawOpenTarget = isRecord(response.result.openTarget) ? response.result.openTarget : null
  if (rawOpenTarget?.kind === 'absolute-file') {
    if (
      typeof rawOpenTarget.absolutePath !== 'string' ||
      rawOpenTarget.absolutePath.length === 0 ||
      typeof rawOpenTarget.grantId !== 'string' ||
      rawOpenTarget.grantId.length === 0
    ) {
      return null
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Preserve the established response shape at this boundary.
  const baseResolved = accepted.value as RuntimeTerminalPathResolution
  const rawReadOnly = rawOpenTarget?.readOnly
  const failClosedReadOnly =
    rawOpenTarget?.kind === 'absolute-file' &&
    (rawReadOnly === true || (rawReadOnly !== undefined && typeof rawReadOnly !== 'boolean'))
  const resolved: RuntimeTerminalPathResolution =
    failClosedReadOnly && baseResolved.openTarget?.kind === 'absolute-file'
      ? {
          ...baseResolved,
          openTarget: {
            ...baseResolved.openTarget,
            readOnly: true
          }
        }
      : baseResolved
  return resolved.exists &&
    (!resolved.isDirectory || resolvedWorkspaceRootId(canOpenWorkspace, resolved))
    ? resolved
    : null
}
