import type { RuntimeNativeChatFileContext } from '../../../../src/shared/native-chat/file-access/native-chat-file-context'
import type { RpcFailure } from '../../transport/rpc/rpc-wire-types'
import {
  terminalArtifactPathResolve,
  type MobileFilePreviewRpcSender
} from '../preview/mobile-file-preview-operations'
import { isTerminalArtifactGrantError } from './terminal-artifact-grant-error'

export type MobileTerminalArtifactPreviewSource = {
  source: 'terminalArtifact'
  worktreeId: string
  absolutePath: string
  grantId: string
  terminalHandle?: string
  pathText?: string
  cwd?: string
  nativeChatContext?: RuntimeNativeChatFileContext
  readOnly?: true
}

export type TerminalArtifactRetryOptions = {
  onTerminalArtifactSourceRefreshed?: (source: MobileTerminalArtifactPreviewSource) => void
  refreshGrant?: boolean
  isCurrent?: () => boolean
}

/** Takes the refusal rather than the envelope: every caller already routed on its own acceptance. */
export async function refreshTerminalArtifactSourceAfterGrantFailure(
  client: MobileFilePreviewRpcSender,
  source: MobileTerminalArtifactPreviewSource,
  refusal: RpcFailure['error'],
  options: TerminalArtifactRetryOptions = {}
): Promise<MobileTerminalArtifactPreviewSource | null> {
  if (options.isCurrent?.() === false || !isTerminalArtifactGrantFailure(refusal, options)) {
    return null
  }
  const reply = await terminalArtifactPathResolve.request(client, {
    worktree: `id:${source.worktreeId}`,
    pathText: source.pathText ?? source.absolutePath,
    ...(source.cwd ? { cwd: source.cwd } : {}),
    ...(source.terminalHandle ? { terminal: source.terminalHandle } : {}),
    ...(source.nativeChatContext ? { nativeChatContext: source.nativeChatContext } : {})
  })
  if (options.isCurrent?.() === false) {
    return null
  }
  if (!reply.ok || !isRecord(reply.result)) {
    return null
  }
  const rawOpenTarget = isRecord(reply.result.openTarget) ? reply.result.openTarget : null
  if (
    rawOpenTarget &&
    rawOpenTarget.readOnly !== undefined &&
    typeof rawOpenTarget.readOnly !== 'boolean'
  ) {
    return null
  }
  const resolved = terminalArtifactPathResolve.interpret(reply)
  if (!resolved.accepted) {
    return null
  }
  const result = resolved.value
  if (!isTerminalArtifactResolution(result)) {
    return null
  }
  if (result.openTarget.absolutePath !== source.absolutePath) {
    return null
  }
  return {
    source: 'terminalArtifact',
    worktreeId: source.worktreeId,
    absolutePath: result.openTarget.absolutePath,
    grantId: result.openTarget.grantId,
    ...(source.terminalHandle ? { terminalHandle: source.terminalHandle } : {}),
    ...(source.pathText ? { pathText: source.pathText } : {}),
    ...(source.cwd ? { cwd: source.cwd } : {}),
    ...(source.nativeChatContext ? { nativeChatContext: source.nativeChatContext } : {}),
    ...(source.readOnly === true || result.openTarget.readOnly === true
      ? { readOnly: true as const }
      : {})
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isTerminalArtifactGrantFailure(
  refusal: RpcFailure['error'],
  options: TerminalArtifactRetryOptions
): boolean {
  if (options.refreshGrant === false) {
    return false
  }
  return isTerminalArtifactGrantError(`${refusal.code} ${refusal.message}`)
}

function isTerminalArtifactResolution(result: unknown): result is {
  exists: true
  isDirectory: false
  openTarget: { kind: 'absolute-file'; absolutePath: string; grantId: string; readOnly?: true }
} {
  if (!result || typeof result !== 'object') {
    return false
  }
  const resolution = result as {
    exists?: unknown
    isDirectory?: unknown
    openTarget?: { kind?: unknown; absolutePath?: unknown; grantId?: unknown }
  }
  return (
    resolution.exists === true &&
    resolution.isDirectory === false &&
    resolution.openTarget?.kind === 'absolute-file' &&
    typeof resolution.openTarget.absolutePath === 'string' &&
    typeof resolution.openTarget.grantId === 'string'
  )
}
