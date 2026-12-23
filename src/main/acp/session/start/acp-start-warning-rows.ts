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

/** Warning rows a started chat writes: history it lost, settings its saved session kept, and an
 *  agent too old to report back. */
export async function acpStartWarningRows(
  { spec, resume, reopenNotice }: Pick<AcpStructuredLaunch, 'spec' | 'resume' | 'reopenNotice'>,
  takeover: Awaited<ReturnType<typeof acpReopenTakeover>> | null,
  initialized: InitializeResponse,
  started: AcpSessionStarted
): Promise<ProviderTimelineEvent[]> {
  const providerSessionId = started.sessionId
  const notice = started.kind === 'new' ? null : await reopenNotice?.()
  // Include warning rows missed by earlier failed starts.
  const lost = [...(resume?.lossKeys ?? []), ...(takeover?.replaces ? [takeover.replaces] : [])]
  const agentName = acpAgentName(spec.agent)
  return [
    ...lost.flatMap(({ key, reason }) =>
      acpSessionNotRestoredRow(key, providerSessionId, agentName, reason)
    ),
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
