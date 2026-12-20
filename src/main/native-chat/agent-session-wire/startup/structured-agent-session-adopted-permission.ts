// Saves and announces the mode an adopted CLI session's agent kept when it refused the chat's
// saved permission mode.

import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-turn-notice'
import {
  AGENT_PERMISSION_KEPT_FRAME_KIND,
  agentPermissionKeptText
} from '../../../../shared/native-chat/transcript/notices/agent-permission-kept-notice'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../../agent-session-journal/item-lifecycle/journal-payload-bounds'
import type { StructuredAgentSessionAdoptedPermission } from './structured-agent-session-provider-open-contract'

/** Persists the enforced mode before the started handle so a restart opens in the same mode. */
export async function saveAdoptedPermissionMode(
  context: {
    deps: Pick<StructuredAgentSessionHostDeps, 'store' | 'logger'>
    now: () => number
  },
  sessionId: string,
  fence: number,
  enforced: StructuredAgentSessionAdoptedPermission['enforced']
): Promise<'committed' | 'superseded' | 'failed'> {
  const record = context.deps.store.getRecord(sessionId)
  if (!record || record.permissionMode === enforced) {
    return 'superseded'
  }
  try {
    await context.deps.store.replaceSessionOptions({
      sessionId,
      fence,
      permissionMode: enforced,
      now: context.now()
    })
  } catch (error) {
    context.deps.logger.warn('saving the adopted session enforced permission mode failed', {
      scope: 'agent-start',
      sessionId,
      error
    })
    return 'failed'
  }
  return 'committed'
}

/** Records the warning row for any mismatch between the saved and enforced adoption modes. */
export async function recordAdoptedPermissionNotice(
  context: {
    deps: Pick<StructuredAgentSessionHostDeps, 'store' | 'logger'>
    sessions: Map<string, StructuredAgentSessionHostSession>
  },
  sessionId: string,
  fence: number,
  key: string,
  permission: StructuredAgentSessionAdoptedPermission
): Promise<void> {
  const session = context.sessions.get(sessionId)
  const record = context.deps.store.getRecord(sessionId)
  if (!session || !record) {
    return
  }
  const notice = {
    agent: record.provider,
    mode: permission.wanted,
    running: permission.enforced
  }
  try {
    await session.journal.appendItem(
      { provider: 'orca', clientMessageId: `adopted-permission-kept:${key}` },
      {
        kind: 'status',
        text: agentPermissionKeptText(notice),
        tone: 'warning',
        presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
        providerFrame: {
          provider: 'orca',
          kind: AGENT_PERMISSION_KEPT_FRAME_KIND,
          payload: boundPayload(JSON.stringify(notice), PROVIDER_FRAME_PAYLOAD_LIMITS)
        }
      },
      { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  } catch (error) {
    context.deps.logger.warn('recording the adopted session permission notice failed', {
      scope: 'agent-start',
      sessionId,
      error
    })
  }
}
