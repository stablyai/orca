import { acpBeforeResumeReplacementReason } from './acp-conversation-backend-contract'
import type { AcpLaunchSpec, AcpSessionStoreLaunchFields } from './acp-launch-contract'
import type { AcpStructuredLaunch } from './acp-structured-launch-resolution'
import type { AcpSessionStarted } from '../protocol/acp-session-setup'

type AcpPreparedSessionStore = {
  args?: readonly string[]
  commitMigration?: () => Promise<void>
  discardMigration?: () => Promise<void>
}

export type PrepareAcpSessionStore = (input: {
  sessionId: string
  dataDirectory: string
  accountHome?: AcpStructuredLaunch['accountHome']
  env: Readonly<Record<string, string>>
  antigravityChatAuth?: AcpStructuredLaunch['antigravityChatAuth']
  adoptedTranscript?: string
  resumeNativeId?: string
  mayBeUnsaved?: () => Promise<boolean>
  assertCurrent: () => void
}) => Promise<AcpPreparedSessionStore | undefined>

export type AcpSessionMigrationLaunch = AcpSessionStoreLaunchFields & {
  spec: { conversationBackend?: AcpLaunchSpec['conversationBackend'] }
  antigravityChatAuth?: AcpStructuredLaunch['antigravityChatAuth']
  mcpServers?: AcpStructuredLaunch['mcpServers']
  orcaMcpServerNames?: AcpStructuredLaunch['orcaMcpServerNames']
  botScopedMcp?: AcpStructuredLaunch['botScopedMcp']
  hostMcpConfigAbsent?: AcpStructuredLaunch['hostMcpConfigAbsent']
  resume?: Pick<
    NonNullable<AcpStructuredLaunch['resume']>,
    'sessionId' | 'cursor' | 'adopted' | 'poisoned'
  > | null
}

/** True when the handshake is already known to replace `resume` with a fresh session before reopening. */
export function shouldSkipAcpSessionMigration(launch: AcpSessionMigrationLaunch): boolean {
  const { resume } = launch
  if (!resume) {
    return false
  }
  return Boolean(
    resume.poisoned ||
    acpBeforeResumeReplacementReason(launch.spec.conversationBackend, launch, resume)
  )
}

/** Commits a staged session migration when reopen succeeded, or discards it on replacement takeover. */
export async function settleAcpSessionMigration(
  launch: Pick<AcpSessionStoreLaunchFields, 'commitSessionMigration' | 'discardSessionMigration'>,
  kept: unknown,
  started: Pick<AcpSessionStarted, 'kind' | 'sessionId'> | null,
  resume: Pick<NonNullable<AcpStructuredLaunch['resume']>, 'sessionId'> | null,
  assertCurrent: () => void
): Promise<void> {
  if (kept) {
    return
  }
  const reopenedSame = Boolean(
    started && resume && started.kind !== 'new' && started.sessionId === resume.sessionId
  )
  const settle = reopenedSame ? launch.commitSessionMigration : launch.discardSessionMigration
  if (!settle) {
    return
  }
  assertCurrent()
  await settle().catch(() => undefined)
  assertCurrent()
}
