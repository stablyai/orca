import { BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { LspDiagnosticsEvent, LspStartupFailureEvent } from '../../shared/lsp-types'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import type { LanguageServerCommand } from './language-server-registry'

export type SessionKey = string

const UNSUPPORTED_HOST_REASON = 'Language servers run only for local workspaces'
const UNSUPPORTED_RUNTIME_REASON = 'LSP is not available for runtime environments yet'

export function sessionKey(args: {
  worktreePath: string
  languageId: string
  connectionId?: string
  runtimeEnvironmentId?: string
}): SessionKey {
  return `${args.connectionId ?? 'local'}\0${args.runtimeEnvironmentId ?? 'default'}\0${args.worktreePath}\0${args.languageId}`
}

export function unsupportedHostReason(args: {
  runtimeEnvironmentId?: string
  connectionId?: string
}): string | null {
  if (args.connectionId) {
    return UNSUPPORTED_HOST_REASON
  }
  return args.runtimeEnvironmentId ? UNSUPPORTED_RUNTIME_REASON : null
}

export function assertLocalHost(args: {
  runtimeEnvironmentId?: string
  connectionId?: string
}): void {
  const reason = unsupportedHostReason(args)
  if (reason) {
    throw new Error(reason)
  }
}

// One index per worktree and language under Orca's data, so a server never writes into the repository.
export function workspaceDataDirFor(
  server: LanguageServerCommand,
  args: { worktreePath: string; languageId: string }
): string | undefined {
  if (!server.workspaceDataFlag) {
    return undefined
  }
  const rootHash = createHash('sha256').update(args.worktreePath).digest('hex').slice(0, 16)
  return join(getCanonicalUserDataPath(), 'language-servers', args.languageId, rootHash)
}

function publishToWindows(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload)
    }
  }
}

export function publishDiagnostics(event: LspDiagnosticsEvent): void {
  publishToWindows('lsp:diagnostics', event)
}

export function publishStartupFailure(event: LspStartupFailureEvent): void {
  publishToWindows('lsp:startupFailure', event)
}

/** Logs a failure and marks the server unavailable for this worktree in every window. */
export function announceStartupFailure(
  context: Omit<LspStartupFailureEvent, 'reason' | 'failedAt'>,
  failure: { reason: string; failedAt: number }
): void {
  console.warn(`[lsp:${context.languageId}] ${failure.reason}`)
  publishStartupFailure({
    worktreePath: context.worktreePath,
    languageId: context.languageId,
    reason: failure.reason,
    failedAt: failure.failedAt,
    connectionId: context.connectionId,
    runtimeEnvironmentId: context.runtimeEnvironmentId
  })
}
