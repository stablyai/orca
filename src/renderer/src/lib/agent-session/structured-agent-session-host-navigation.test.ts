import { describe, expect, it } from 'vitest'
import { ActivateTab } from '../../../../shared/rpc-contract/session-tabs/session-tabs-schemas-params'
import {
  navigationTargetsHost,
  resolveRuntimeNavigationTarget
} from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  structuredChatTabActivationParams,
  type StructuredChatTabActivationOptions
} from './structured-agent-session-host-navigation'

const LOCAL: RuntimeClientTarget = { kind: 'local' }
const SERVER: RuntimeClientTarget = { kind: 'environment', environmentId: 'paired-server' }

/** Whether the host, deciding session.tabs.activate for a desktop IPC caller (no clientKind), sends
 *  ui:focusEditorTab back to the owner's window. */
function hostRefocusesWindow(
  sessionId: string,
  owner: RuntimeClientTarget,
  options?: StructuredChatTabActivationOptions
): boolean {
  const params = ActivateTab.parse(
    structuredChatTabActivationParams('folder:bot-home', sessionId, owner, options)
  )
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
    // An Activity open of a bot's thread chat, then the person's pick of the bot's Home on its page.
    const picks = ['thread-chat', 'home']
    for (const replies of orders(picks)) {
      let selected = picks.at(-1)
      for (const sessionId of replies) {
        if (hostRefocusesWindow(sessionId, LOCAL, { shownHere: true })) {
          selected = sessionId
        }
      }
      expect(selected).toBe('home')
    }
  })

  it('keeps every other activation as it was', () => {
    expect(hostRefocusesWindow('home', LOCAL, { callerOnly: true })).toBe(false)
    expect(hostRefocusesWindow('home', SERVER, { shownHere: true })).toBe(true)
    // A Home not in this window yet opens when the host's activation arrives.
    expect(hostRefocusesWindow('home', LOCAL)).toBe(true)
  })
})
