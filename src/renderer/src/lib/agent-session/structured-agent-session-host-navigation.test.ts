import { describe, expect, it } from 'vitest'
import { ActivateTab } from '../../../../shared/rpc-contract/session-tabs/session-tabs-schemas-params'
import {
  navigationTargetsHost,
  resolveRuntimeNavigationTarget
} from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { structuredChatActivationNavigation } from './structured-agent-session-host-navigation'

const LOCAL: RuntimeClientTarget = { kind: 'local' }

/** What the host does with this window's activation, as session.tabs.activate decides it for a
 *  desktop IPC caller (no clientKind): true when it sends ui:focusEditorTab back to this window. */
function hostRefocusesThisWindow(tabId: string, target: RuntimeClientTarget): boolean {
  const navigation = structuredChatActivationNavigation(target, true)
  const params = ActivateTab.parse({
    worktree: 'folder:bot-home',
    tabId: `agent-session:${tabId}`,
    ...(navigation ? { navigation } : {})
  })
  return navigationTargetsHost(
    resolveRuntimeNavigationTarget({
      navigation: params.navigation,
      notifyClients: params.notifyClients
    })
  )
}

function orders<T>(items: readonly T[]): T[][] {
  return items.length <= 1
    ? [[...items]]
    : items.flatMap((item, index) =>
        orders([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest])
      )
}

describe('a chat this window selected', () => {
  it('stays selected however the host answers earlier selections', () => {
    // An Activity open of a bot's thread chat, then the person's click on Home in the same bot page.
    const picks = ['thread-chat', 'home']
    for (const replies of orders(picks)) {
      let selected = picks.at(-1)
      for (const tabId of replies) {
        if (hostRefocusesThisWindow(tabId, LOCAL)) {
          selected = tabId
        }
      }
      expect(selected).toBe('home')
    }
  })

  it('still moves a server-owned chat on the server', () => {
    expect(
      hostRefocusesThisWindow('home', { kind: 'environment', environmentId: 'paired-server' })
    ).toBe(true)
  })
})
