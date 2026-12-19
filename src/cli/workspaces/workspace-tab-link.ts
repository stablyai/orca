import {
  hostSnapshotAffirmsAgentSessions,
  hostSnapshotAffirmsClientHostedPages
} from '../../shared/remote-runtime/session-graph/host-session-snapshot-authority'
import type { RuntimeMobileSessionTabsResult } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { getRequiredWorktreeSelector } from '../workspace-selection/workspace-selector'
import type { RuntimeMobileSessionClientTab } from '../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { readCallerPaneKey } from '../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { chatPaneKey } from '../../shared/agent-session/view/chat-pane-address'
import { agentTabLinks, VIEW_TAB_KEY } from '../../shared/agent-conversations/agent-tab-link'

function workspaceTabLink(tab: RuntimeMobileSessionClientTab) {
  let key: string
  let self = false
  if (tab.type === 'agent-session') {
    key = chatPaneKey(tab.sessionId)
    self = tab.sessionId === readInjectedAgentSessionId()
  } else if (tab.type === 'terminal') {
    key = `${tab.parentTabId}:${tab.leafId}`
    self = key === readCallerPaneKey(process.env)
  } else {
    key = VIEW_TAB_KEY + tab.id
  }
  return { type: tab.type, title: tab.title, self, ...agentTabLinks(key) }
}

export const WORKSPACE_TAB_HANDLERS: Record<string, CommandHandler> = {
  'worktree tabs': async ({ flags, client, cwd, json }) => {
    const worktree = await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
    const reply = await client.call<RuntimeMobileSessionTabsResult>('session.tabs.list', {
      worktree
    })
    const complete =
      hostSnapshotAffirmsAgentSessions(reply.result) &&
      hostSnapshotAffirmsClientHostedPages(reply.result)
    const tabs = reply.result.tabs.map(workspaceTabLink)
    printResult(
      { ...reply, result: { worktree: reply.result.worktree, complete, tabs } },
      json,
      (value) => {
        const lines = value.tabs.map((tab) =>
          [tab.type, tab.title, tab.self ? '(this tab)' : tab.tabLink].join(' ')
        )
        if (!value.complete) {
          lines.push('Tab inventory is incomplete. Retry in a moment.')
        }
        return lines.join('\n') || 'No open tabs.'
      }
    )
  }
}
