import type { RuntimeNativeChatFileContext } from '../../../../src/shared/native-chat/file-access/native-chat-file-context'
import type { RpcFailure, RpcResponse } from '../../transport/rpc/rpc-wire-types'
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
  /** Throw when the host could not answer for now, so a caller can tell "try again" from "link is dead". */
  throwWhenHostUnavailable?: boolean
  signal?: AbortSignal
}

// The host's runtime or window was down; the grant may still renew once it is back.
export class TerminalArtifactResolveUnavailableError extends Error {
  constructor(code: string) {
    super(`the host could not renew the file link (${code})`)
    this.name = 'TerminalArtifactResolveUnavailableError'
  }
}

function isHostUnavailableRefusal(reply: RpcResponse): boolean {
  if (reply.ok) {
    return false
  }
  const text = `${reply.error.code} ${reply.error.message}`
  return text.includes('renderer_unavailable') || text.includes('runtime_unavailable')
}

/** Takes the refusal rather than the envelope: every caller already routed on its own acceptance. */
export async function refreshTerminalArtifactSourceAfterGrantFailure(
  client: MobileFilePreviewRpcSender,
  source: MobileTerminalArtifactPreviewSource,
  refusal: RpcFailure['error'],
  options: TerminalArtifactRetryOptions = {}
): Promise<MobileTerminalArtifactPreviewSource | null> {
  if (
    options.signal?.aborted ||
    options.isCurrent?.() === false ||
    !isTerminalArtifactGrantFailure(refusal, options)
  ) {
    return null
  }
  const params = {
    worktree: `id:${source.worktreeId}`,
    pathText: source.pathText ?? source.absolutePath,
    ...(source.cwd ? { cwd: source.cwd } : {}),
    ...(source.terminalHandle ? { terminal: source.terminalHandle } : {}),
    ...(source.nativeChatContext ? { nativeChatContext: source.nativeChatContext } : {})
  }
  const reply = options.signal
    ? await terminalArtifactPathResolve.request(client, params, { signal: options.signal })
    : await terminalArtifactPathResolve.request(client, params)
  if (options.signal?.aborted || options.isCurrent?.() === false) {
    return null
  }
  if (options.throwWhenHostUnavailable && isHostUnavailableRefusal(reply)) {
    throw new TerminalArtifactResolveUnavailableError(reply.ok ? '' : reply.error.code)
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
    ...(source.readOnly || result.openTarget.readOnly === true ? { readOnly: true as const } : {})
  }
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
