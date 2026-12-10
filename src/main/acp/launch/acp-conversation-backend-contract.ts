import type { AcpSessionStarted } from '../protocol/acp-session-setup'
import type { AcpStructuredLaunch } from './acp-structured-launch-resolution'

export type AcpConversationBackendLaunch = Pick<
  AcpStructuredLaunch,
  | 'antigravityChatAuth'
  | 'mcpServers'
  | 'orcaMcpServerNames'
  | 'botScopedMcp'
  | 'hostMcpConfigAbsent'
> & {
  /** True only when resuming an adopted external conversation (`origin === 'adopted'`). */
  adopted?: true
}

export type AcpConversationBackendReplacementReason = 'backend-changed' | 'mcp-servers-changed'

export type AcpConversationBackendReplacementDetail =
  | 'auth-changed'
  | 'unrecognized-cursor'
  | 'pre-mcp-cursor'
  | 'cursorless-bot-scope'
  | 'cursorless-with-mcp'
  | 'mcp-server-removed'
  | 'mcp-digest-changed'

export type AcpConversationBackend = {
  record(
    launch: AcpConversationBackendLaunch,
    response: AcpSessionStarted['response'],
    resumedCursor?: string,
    reattach?: { kept: boolean; effectiveModel?: string }
  ): string | undefined
  withModel?(cursor: string | undefined, model: string | undefined): string | undefined
  recordedModel?(cursor: string | undefined, effort?: string): string | undefined
  movedBeforeResume?(cursor: string | undefined, launch: AcpConversationBackendLaunch): boolean
  replacementReasonBeforeResume?(
    cursor: string | undefined,
    launch: AcpConversationBackendLaunch
  ): AcpConversationBackendReplacementReason | undefined
  /** Safe diagnostic code explaining why `replacementReasonBeforeResume` triggered. */
  replacementDetailBeforeResume?(
    cursor: string | undefined,
    launch: AcpConversationBackendLaunch
  ): AcpConversationBackendReplacementDetail | undefined
  movedAfterResume?(cursor: string | undefined, response: AcpSessionStarted['response']): boolean
  offeredResumeModel?(
    cursor: string | undefined,
    response: AcpSessionStarted['response']
  ): string | undefined
  /** Resume cursor carried onto a native copy; prevents non-adopted cursorless forks from impersonating external adoptions. */
  copyCursor?(
    cursor: string | undefined,
    launch: AcpConversationBackendLaunch,
    sourceAdopted: boolean
  ): string | undefined
}

export function acpBackendLaunchForResume(
  launch: AcpConversationBackendLaunch,
  resume: { adopted?: true } | null | undefined
): AcpConversationBackendLaunch {
  return resume?.adopted ? { ...launch, adopted: true } : launch
}

/** Shared pre-resume replacement decision so migration, handshake, and kept-agent checks stay aligned. */
export function acpBeforeResumeReplacementReason(
  backend: AcpConversationBackend | undefined,
  launch: AcpConversationBackendLaunch,
  resume: { cursor?: string; adopted?: true } | null | undefined
): AcpConversationBackendReplacementReason | undefined {
  if (!backend || !resume) {
    return undefined
  }
  const target = acpBackendLaunchForResume(launch, resume)
  return backend.replacementReasonBeforeResume
    ? backend.replacementReasonBeforeResume(resume.cursor, target)
    : backend.movedBeforeResume?.(resume.cursor, target)
      ? 'backend-changed'
      : undefined
}
