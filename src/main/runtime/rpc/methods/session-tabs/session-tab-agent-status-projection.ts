import { AGENT_SESSION_BOUNDARY_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { AGENT_STATUS_RESTORED_UNCONFIRMED_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import type { RuntimeMobileSessionAgentTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { withoutSessionTabs } from '#shared/remote-runtime/session-graph/session-tabs-without'
import {
  clientRendersStructuredAgent,
  supportsStructuredAgentSessions
} from '../structured-sessions/structured-agent-session-policy'

type SessionTabsPayload = RuntimeMobileSessionTabsResult | RuntimeMobileSessionTabsSnapshot

/** Names the phone app, not desktop, as the update; capped at 128px / one line, so ~15-18 characters render. */
const STRUCTURED_CHAT_UPDATE_REQUIRED_TAB_TITLE = 'Update mobile'

function clientCanRenderStructuredAgentSessionTab(
  tab: RuntimeMobileSessionAgentTab,
  clientCapabilities: readonly RuntimeCapability[] | undefined
): boolean {
  // Legacy clients render only Claude/Codex chats; require explicit support for other agents to avoid empty panes.
  return clientRendersStructuredAgent(clientCapabilities, tab.agent)
}

function resolveMobileStructuredChatFallbackTitle(
  tab: RuntimeMobileSessionAgentTab,
  args: {
    clientKind: 'mobile' | 'runtime' | undefined
    clientCapabilities: readonly RuntimeCapability[] | undefined
  }
): string | null {
  if (
    args.clientKind !== 'mobile' ||
    clientCanRenderStructuredAgentSessionTab(tab, args.clientCapabilities)
  ) {
    return null
  }
  return STRUCTURED_CHAT_UPDATE_REQUIRED_TAB_TITLE
}

/** A paired client that can't draw chats and isn't a phone gets no chat rows at all. */
export function sessionTabsHideAllAgentSessions(
  clientKind: 'mobile' | 'runtime' | undefined,
  clientCapabilities: readonly RuntimeCapability[] | undefined
): boolean {
  return (
    clientKind !== 'mobile' && !supportsStructuredAgentSessions({ clientKind, clientCapabilities })
  )
}

export function projectSessionTabAgentStatus(
  payload: RuntimeMobileSessionTabsResult,
  clientKind: 'mobile' | 'runtime' | undefined,
  clientCapabilities: readonly RuntimeCapability[] | undefined
): RuntimeMobileSessionTabsResult {
  let projected: RuntimeMobileSessionTabsResult
  if (clientKind === 'mobile') {
    // Keep an actionable fallback row so the chat is discoverable; retaining it needs no layout repair.
    projected = projectUnsupportedAgentSessionTabTitles(payload, {
      clientKind,
      clientCapabilities
    })
  } else {
    const hideAll = sessionTabsHideAllAgentSessions(clientKind, clientCapabilities)
    projected = hideAll ? projectAgentSessionTabsOut(payload, () => true) : payload
    // Gate chat rows by client rendering support or selection opens neither chat nor terminal.
    if (!hideAll && clientKind !== undefined) {
      projected = projectAgentSessionTabsOut(
        projected,
        (tab) => !clientCanRenderStructuredAgentSessionTab(tab, clientCapabilities)
      )
    }
  }
  if (
    clientKind !== undefined &&
    !clientCapabilities?.includes(AGENT_STATUS_RESTORED_UNCONFIRMED_RUNTIME_CAPABILITY)
  ) {
    projected = projectRestoredAgentStatusAsLegacyDone(projected)
  }
  // Legacy done completion applies only to paired runtimes; mobile retains rows without changing v2 authentication.
  if (
    clientKind !== 'runtime' ||
    clientCapabilities?.includes(AGENT_SESSION_BOUNDARY_RUNTIME_CAPABILITY)
  ) {
    return projected
  }

  let changed = false
  const tabs = projected.tabs.map((tab) => {
    if (tab.type !== 'terminal' || !tab.agentStatus?.sessionBoundary) {
      return tab
    }
    changed = true
    const { agentStatus: _boundary, ...legacyTab } = tab
    return legacyTab
  })
  return changed ? { ...projected, tabs } : projected
}

/** What hosts published for a restored turn before clients could read it as unverifiable. */
function projectRestoredAgentStatusAsLegacyDone<TPayload extends SessionTabsPayload>(
  payload: TPayload
): TPayload {
  let changed = false
  const tabs = payload.tabs.map((tab) => {
    if (tab.type !== 'terminal' || tab.agentStatus?.restoredUnconfirmed !== true) {
      return tab
    }
    changed = true
    const { restoredUnconfirmed: _restored, ...legacyStatus } = tab.agentStatus
    return { ...tab, agentStatus: { ...legacyStatus, state: 'done' as const, prompt: '' } }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only terminal tabs' agentStatus changed; every other TPayload field is spread through unchanged.
  return changed ? ({ ...payload, tabs } as TPayload) : payload
}

function projectUnsupportedAgentSessionTabTitles<TPayload extends SessionTabsPayload>(
  payload: TPayload,
  args: {
    clientKind: 'mobile'
    clientCapabilities: readonly RuntimeCapability[] | undefined
  }
): TPayload {
  let changed = false
  const tabs = payload.tabs.map((tab) => {
    if (tab.type !== 'agent-session') {
      return tab
    }
    const title = resolveMobileStructuredChatFallbackTitle(tab, args)
    if (title === null) {
      return tab
    }
    changed = true
    return { ...tab, title }
  })
  return changed ? ({ ...payload, tabs } as TPayload) : payload
}

export function assertAgentSessionTabDestructiveMutationSupported(
  payload: SessionTabsPayload,
  tabId: string,
  clientKind: 'mobile' | 'runtime' | undefined,
  clientCapabilities: readonly RuntimeCapability[] | undefined
): void {
  if (clientKind === undefined) {
    return
  }
  const tab = payload.tabs.find((candidate) => candidate.id === tabId)
  if (
    tab?.type === 'agent-session' &&
    !clientCanRenderStructuredAgentSessionTab(tab, clientCapabilities)
  ) {
    throw new Error('structured_agent_session_unsupported')
  }
}

function projectAgentSessionTabsOut(
  payload: RuntimeMobileSessionTabsResult,
  shouldHide: (tab: RuntimeMobileSessionAgentTab) => boolean
): RuntimeMobileSessionTabsResult {
  const hiddenIds = new Set(
    payload.tabs
      .filter((tab) => tab.type === 'agent-session' && shouldHide(tab))
      .map((tab) => tab.id)
  )
  return hiddenIds.size === 0 ? payload : withoutSessionTabs(payload, hiddenIds)
}
