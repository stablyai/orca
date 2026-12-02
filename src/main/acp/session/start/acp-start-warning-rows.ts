import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import { agentSessionHostStatusBody } from '../../../../shared/agent-session/view/agent-session-host-status-rows'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../../../shared/app-lifecycle/identity/app-version'
import type { AcpDialect } from '../../acp-dialects/acp-dialect'
import { acpSessionNotRestoredRow, type acpReopenTakeover } from './acp-session-reopen-failure'
import { acpAgentName } from '../acp-structured-agent-definitions'
import type { InitializeResponse } from '../../generated/acp-protocol.generated'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'

/** Warning rows a started chat writes: history it lost, and an agent too old to report back. */
export function acpStartWarningRows(
  { spec, resume }: Pick<AcpStructuredLaunch, 'spec' | 'resume'>,
  takeover: Awaited<ReturnType<typeof acpReopenTakeover>> | null,
  initialized: InitializeResponse,
  providerSessionId: string
): ProviderTimelineEvent[] {
  // Include warning rows missed by earlier failed starts.
  const lost = [...(resume?.lossKeys ?? []), ...(takeover?.replaces ? [takeover.replaces] : [])]
  const agentName = acpAgentName(spec.agent)
  const carriesHistory = Boolean(spec.conversationBackend)
  return [
    ...lost.flatMap(({ key, reason }) =>
      acpSessionNotRestoredRow(key, providerSessionId, agentName, reason, carriesHistory)
    ),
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
  return [
    {
      type: 'item.update',
      item: `agent-outdated:${version}`,
      lossWarning: true,
      body: { ...agentSessionHostStatusBody(outdated.notice), tone: 'warning' },
      join: { thread: providerSessionId }
    }
  ]
}
