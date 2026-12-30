import { createElement, useRef, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../src/shared/agent-session/view/chat-pane-address'
import {
  publishPageDeviceStore,
  type PageDeviceStore
} from '../mobile-web-shell/bridge/page-storage/page-device-store'
import { mountFixture } from '../test-support/mount-fixture'
import { encodeStoredChatTranscript } from './native-chat/transcript/persistence/mobile-native-chat-transcript-encode'
import {
  chatTranscriptStoreKey,
  storedTabChatTranscriptIdentity
} from './native-chat/transcript/persistence/mobile-native-chat-transcript-store'
import { TerminalResumeState } from '../terminal/session/streaming/terminal-stream-resume'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import { useMobileSessionStoredTab } from './use-mobile-session-stored-tab'

type Route = { params: Record<string, string> }

const shell = vi.hoisted(() => {
  const state: { route: Route; deliver: (route: Route) => void } = {
    route: { params: {} },
    deliver: () => {}
  }
  const client = {
    getShellSession: () => ({ route: state.route }),
    onRouteUpdate: (listener: (route: Route) => void) => {
      state.deliver = listener
      return () => {}
    },
    clearRouteParam: () => {}
  }
  return { state, client }
})

vi.mock('expo-router', () => ({
  useLocalSearchParams: () => ({}),
  useNavigation: () => ({ setParams: () => {} })
}))
vi.mock('../transport/connection/client-context.web', () => ({
  usePageBridgeClient: () => shell.client
}))
vi.mock('./session-shell-request', () => ({ useOwnsShellRequest: () => true }))
vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } = await import('../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})

function chatTab(name: string, isActive = false): MobileSessionTab {
  return {
    type: 'agent-session',
    id: `tab-${name}`,
    sessionId: `session-${name}`,
    agent: 'claude',
    title: name,
    isActive
  }
}

function tap(name: string): Route {
  return { params: { paneKey: chatPaneKey(`session-${name}`), paneIntent: `intent-${name}` } }
}

/** A phone store holding these chats; `release` answers the reads made so far. */
async function publishStoredChats(hostId: string, tabs: MobileSessionTab[]) {
  const encoded = await encodeStoredChatTranscript({
    kind: 'structured',
    savedAt: 1_000,
    journal: {
      epoch: 'epoch-1',
      cursor: { epoch: 'epoch-1', sequence: 1 },
      fence: 1,
      items: [],
      submissions: [],
      hasOlder: false
    }
  })
  const rows = new Map(
    tabs.map((tab) => [
      chatTranscriptStoreKey(storedTabChatTranscriptIdentity(hostId, 'wt', tab) ?? ''),
      encoded
    ])
  )
  const waiting: (() => void)[] = []
  const store: PageDeviceStore = {
    available: () => true,
    read: async (_table, keys) => {
      await new Promise<void>((resolve) => waiting.push(resolve))
      return { status: 'ok', values: keys.map((key) => rows.get(key) ?? null) }
    },
    write: async () => ({ written: true })
  }
  publishPageDeviceStore(store)
  return async () => {
    await act(async () => {
      waiting.splice(0).forEach((resolve) => resolve())
      await new Promise((resolve) => setImmediate(resolve))
    })
  }
}

let renderer: ReactTestRenderer | undefined

afterEach(() => {
  act(() => renderer?.unmount())
  publishPageDeviceStore(null)
})

function mountSession(hostId: string, sessionTabs: MobileSessionTab[]) {
  const shown: (string | null)[] = []
  const selected: { current: string | null } = { current: null }
  const Session = (): null => {
    const [activeSessionTabId, setActiveSessionTabId] = useState<string | null>(null)
    shown.push(activeSessionTabId)
    useMobileSessionStoredTab(
      mountFixture<Parameters<typeof useMobileSessionStoredTab>[0]>({
        route: { hostId, worktreeId: 'wt' },
        connection: { client: null, connState: 'disconnected' },
        tabState: {
          sessionTabs,
          activeSessionTabId,
          activeSessionTabIdRef: useRef(null),
          selectedSessionTabIdRef: selected,
          appliedSnapshotMarkerRef: useRef({ epoch: null, version: -1 }),
          setActiveSessionTabId,
          setActiveHandle: () => {}
        },
        terminalState: { terminalsRef: useRef([]), setTerminals: () => {} },
        streams: { terminalResume: new TerminalResumeState() },
        tabReconciliation: { terminalLastRows: [] },
        selection: {
          activeHandleRef: useRef(null),
          activeSessionTabTypeRef: useRef(null),
          pendingSelectionRef: useRef(null)
        },
        nativeChat: {
          nativeChatTranscriptIsLocalReadable: true,
          nativeChatController: { sessionViewReady: true, isTabChatView: () => true }
        }
      })
    )
    return null
  }
  act(() => {
    renderer = create(createElement(Session))
  })
  return { shown, selected }
}

// A wrong chat here has a live composer: the user's reply would go to another agent.
describe('stored chat named by a notification', () => {
  it('opens only the named chat, and drops it for a newer tap the phone holds no copy of', async () => {
    const tabs = [chatTab('a', true), chatTab('b')]
    const release = await publishStoredChats('host-1', tabs)
    shell.state.route = tap('b')
    const { shown, selected } = mountSession('host-1', tabs)
    await release()
    expect(shown.at(-1)).toBe('tab-b')
    expect(selected.current).toBe('tab-b')

    act(() => shell.state.deliver(tap('missing')))
    expect(shown.at(-1)).toBeNull()
    expect(selected.current).toBeNull()
    expect(shown).not.toContain('tab-a')
  })

  it('ignores a late read of the chat a newer tap replaced', async () => {
    const tabs = [chatTab('a', true), chatTab('b'), chatTab('c')]
    const release = await publishStoredChats('host-2', tabs)
    shell.state.route = tap('b')
    const { shown } = mountSession('host-2', tabs)
    act(() => shell.state.deliver(tap('c')))
    await release()
    expect(shown.at(-1)).toBe('tab-c')
    expect(shown).not.toContain('tab-a')
    expect(shown).not.toContain('tab-b')
  })
})
