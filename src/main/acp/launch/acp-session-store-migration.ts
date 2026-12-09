import type { AcpLaunchSpec, AcpSessionStoreLaunchFields } from './acp-launch-contract'
import type { AcpStructuredLaunch } from './acp-structured-launch-resolution'
import type { AcpSessionStarted } from '../protocol/acp-session-setup'

export type AcpSessionMigrationLaunch = AcpSessionStoreLaunchFields & {
  spec: { conversationBackend?: AcpLaunchSpec['conversationBackend'] }
  antigravityChatAuth?: AcpStructuredLaunch['antigravityChatAuth']
  mcpServers?: AcpStructuredLaunch['mcpServers']
  orcaMcpServerNames?: AcpStructuredLaunch['orcaMcpServerNames']
  botScopedMcp?: AcpStructuredLaunch['botScopedMcp']
  resume?: Pick<
    NonNullable<AcpStructuredLaunch['resume']>,
    'sessionId' | 'cursor' | 'poisoned'
  > | null
}

/** True when the handshake is already known to replace `resume` with a fresh session before reopening. */
export function shouldSkipAcpSessionMigration(launch: AcpSessionMigrationLaunch): boolean {
  const { resume } = launch
  if (!resume) {
    return false
  }
  const backend = launch.spec.conversationBackend
  return Boolean(
    resume.poisoned ||
    backend?.replacementReasonBeforeResume?.(resume.cursor, launch) ||
    backend?.movedBeforeResume?.(resume.cursor, launch)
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
