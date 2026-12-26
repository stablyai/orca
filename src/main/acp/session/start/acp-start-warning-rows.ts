import {
  agentSessionFailureWords,
  type AgentSessionFailureWordsContext
} from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { readAgyConversationBackend } from '../../../antigravity/sessions/agy-conversation-backend'
import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import {
  agentSessionHostStatusBody,
  type AgentSessionHostStatusPresentation
} from '../../../../shared/agent-session/view/agent-session-host-status-rows'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../../../shared/app-lifecycle/identity/app-version'
import type { AcpDialect } from '../../acp-dialects/acp-dialect'
import { acpSessionNotRestoredRow, type acpReopenTakeover } from './acp-session-reopen-failure'
import { acpAgentName } from '../acp-structured-agent-definitions'
import type { InitializeResponse } from '../../generated/acp-protocol.generated'
import type { AcpSessionStarted } from '../../protocol/acp-session-setup'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'

function antigravityRestart(
  cursor: string | undefined,
  auth: AcpStructuredLaunch['antigravityChatAuth']
): AgentSessionFailureWordsContext['antigravityRestart'] {
  const saved = readAgyConversationBackend(cursor)
  if (!saved) {
    return cursor ? 'unreadable' : 'unknown'
  }
  const method = auth?.method
  const current = method === 'oauth-personal' || method === 'oauth-business' ? 'agy-login' : method
  // With a readable cursor and matching auth, only the resumed model list can trigger this reason.
  if (saved.auth === current) {
    return 'models'
  }
  switch (current) {
    case 'agy-login':
      return saved.auth === 'agent-platform' ? 'platformOff' : 'keyOff'
    case 'agent-platform':
      return saved.auth === 'gemini-api-key' ? 'keyToPlatform' : 'platformOn'
    case 'gemini-api-key':
      return saved.auth === 'agent-platform' ? 'platformToKey' : 'keyOn'
    case undefined:
      return 'unknown'
  }
}

/** Warning rows a started chat writes: history it lost, settings its saved session kept, and an
 *  agent too old to report back. */
export async function acpStartWarningRows(
  launch: Pick<AcpStructuredLaunch, 'spec' | 'resume' | 'reopenNotice' | 'antigravityChatAuth'>,
  takeover: Awaited<ReturnType<typeof acpReopenTakeover>> | null,
  initialized: InitializeResponse,
  started: AcpSessionStarted
): Promise<ProviderTimelineEvent[]> {
  const { spec, resume, reopenNotice } = launch
  const providerSessionId = started.sessionId
  const notice = started.kind === 'new' ? null : await reopenNotice?.()
  // Include warning rows missed by earlier failed starts.
  const lost = [...(resume?.lossKeys ?? []), ...(takeover?.replaces ? [takeover.replaces] : [])]
  const agentName = acpAgentName(spec.agent)
  return [
    ...lost.flatMap((loss) => {
      const rows = acpSessionNotRestoredRow(loss.key, providerSessionId, agentName, loss.reason)
      // Earlier loss keys have no snapshot of the sign-in setting at replacement time.
      if (
        loss !== takeover?.replaces ||
        spec.agent !== 'antigravity' ||
        loss.reason !== 'backend-changed'
      ) {
        return rows
      }
      const row = rows[0]
      if (row?.type === 'item.update' && row.body.kind === 'status' && row.body.failure) {
        const words = agentSessionFailureWords(row.body.failure, {
          surface: 'row',
          antigravityRestart: antigravityRestart(resume?.cursor, launch.antigravityChatAuth)
        })
        row.body = { ...row.body, ...words }
      }
      return rows
    }),
    ...(notice ? [hostStatusRow(notice, notice, providerSessionId)] : []),
    ...outdatedAgentRows(spec.dialect, initialized.agentInfo?.version, providerSessionId)
  ]
}

/** One row per chat and old release; none when the agent is new enough or unnamed. */
function outdatedAgentRows(
  dialect: AcpDialect,
  version: string | undefined,
  providerSessionId: string
): ProviderTimelineEvent[] {
  const outdated = dialect.outdatedBelow
  if (
    !outdated ||
    !version ||
    !isValidAppVersion(version) ||
    compareAppVersions(version, outdated.version) >= 0
  ) {
    return []
  }
  return [hostStatusRow(`agent-outdated:${version}`, outdated.notice, providerSessionId)]
}

function hostStatusRow(
  item: string,
  presentation: AgentSessionHostStatusPresentation,
  providerSessionId: string
): ProviderTimelineEvent {
  return {
    type: 'item.update',
    item,
    lossWarning: true,
    body: { ...agentSessionHostStatusBody(presentation), tone: 'warning' },
    join: { thread: providerSessionId }
  }
}
