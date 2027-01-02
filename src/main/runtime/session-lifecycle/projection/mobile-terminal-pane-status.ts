import {
  normalizeCompatibleAgentStatusEntryForOwner,
  resolveCompatibleAgentTypeForOwner
} from '#shared/agent-status/title/agent-title-owner'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { terminalTitleBlocksExplicitAgentStatus } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import type { MobileTerminalPaneEvidence } from './mobile-terminal-pane-evidence'
import { replacePublishedSessionFields } from './published-session-fields'
import {
  demoteRuntimeMobileAgentStatus,
  renewRuntimeMobileAgentStatusFromPtyTitle
} from './runtime-mobile-agent-status-projection'
import type { RuntimeMobileSessionProjectionHost } from './runtime-mobile-session-projection-contract'

/** The status a window published for a pane, settled against main's evidence; null leaves it to main. */
export function settlePublishedPaneStatus(
  host: RuntimeMobileSessionProjectionHost,
  tab: RuntimeMobileSessionTerminalTab,
  evidence: MobileTerminalPaneEvidence,
  getHookRowsForPane: (paneKey: string) => AgentStatusIpcPayload[]
): { agentStatus?: AgentStatusEntry } | null {
  const published = tab.agentStatus
  if (!published) {
    return null
  }
  const { statusPty } = evidence
  const hostProjection = hostOwnsPublishedStatus(published, evidence)
    ? host.buildPtyStatus(statusPty, tab, null, evidence.retained, getHookRowsForPane)
    : null
  const status = hostProjection
    ? withPublishedLinks(hostProjection.agentStatus, published)
    : renewRuntimeMobileAgentStatusFromPtyTitle(
        ownedPublishedStatus(published, evidence),
        statusPty,
        {
          preserveQuestionUnderShellTitle: true
        }
      )
  if (status && statusOutlivesTitle(status, evidence)) {
    return { agentStatus: status }
  }
  // Idle titles drop stale working spinners but retain transcript identity for native chat.
  return status?.agentType != null
    ? { agentStatus: demoteRuntimeMobileAgentStatus(status, statusPty) }
    : hostProjection
}

/** A sleep marker or an agreed Done refers to the host's record, so it cannot outlive that record. */
function hostOwnsPublishedStatus(
  published: AgentStatusEntry,
  { retained, hookRow }: MobileTerminalPaneEvidence
): boolean {
  return (
    Boolean(published.paneSleep) ||
    (published.state === 'done' && (retained ?? hookRow.live)?.payload.state === 'done')
  )
}

/** The hook-built projection passes a null handle and omits orchestration; paired clients nest workers by the published row's. */
function withPublishedLinks(
  projected: AgentStatusEntry | undefined,
  published: AgentStatusEntry
): AgentStatusEntry | null {
  return projected
    ? {
        ...projected,
        ...(published.terminalHandle ? { terminalHandle: published.terminalHandle } : {}),
        ...(published.orchestration ? { orchestration: published.orchestration } : {}),
        updatedAt: Math.max(projected.updatedAt, published.updatedAt)
      }
    : null
}

function ownedPublishedStatus(
  published: AgentStatusEntry,
  evidence: MobileTerminalPaneEvidence
): AgentStatusEntry {
  return normalizeCompatibleAgentStatusEntryForOwner(
    hookNamesNewerSession(published, evidence)
      ? replacePublishedSessionFields(published, evidence.hookRow)
      : published,
    evidence.ownerAgent,
    evidence.ownerOptions
  )
}

/** A published status may precede hook session identity; native chat still needs a transcript address. */
function hookNamesNewerSession(
  published: AgentStatusEntry,
  { hookRow, ownerAgent, ownerOptions }: MobileTerminalPaneEvidence
): boolean {
  const isNewer =
    !published.providerSession || (hookRow.providerSessionReceivedAt ?? -1) >= published.updatedAt
  if (!hookRow.providerSession || !isNewer) {
    return false
  }
  const publishedAgent =
    resolveCompatibleAgentTypeForOwner(published.agentType, ownerAgent, ownerOptions) ?? ownerAgent
  const sessionAgent = resolveCompatibleAgentTypeForOwner(
    hookRow.providerSessionAgentType,
    ownerAgent,
    ownerOptions
  )
  return !publishedAgent || !sessionAgent || publishedAgent === sessionAgent
}

function statusOutlivesTitle(
  status: AgentStatusEntry,
  { statusPty, titleEvidence }: MobileTerminalPaneEvidence
): boolean {
  // A title renew already dated against the hook (e.g. ConPTY's spawn-time shell title) cannot re-demote it (#32467).
  const titleAlreadyWeighed =
    status.state !== 'done' &&
    statusPty?.lastOscTitleEpochMs != null &&
    titleEvidence === (statusPty.lastOscTitle?.trim() || null)
  return (
    titleAlreadyWeighed ||
    // Only shell/management proves release; neutral Terminal/editor/cwd titles cannot justify done that fights clients' live status.
    !terminalTitleBlocksExplicitAgentStatus(titleEvidence) ||
    // Live prompt/tool status must survive non-agent titles or interactivePrompt disappears.
    status.interactivePrompt != null ||
    status.toolName != null
  )
}
