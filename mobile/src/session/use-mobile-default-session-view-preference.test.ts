import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  loadDefaultSessionView,
  loadNewAgentSurface,
  loadSettingsDefaultSessionView,
  saveDefaultSessionView,
  saveNewAgentSurface,
  saveSettingsDefaultSessionView
} from '../storage/session-view-preferences'
import { writeMirroredStorage } from '../storage/mirrored-storage-keys'
import { resolveNewTabAgentSurfaces } from './agent-launch/new-tab-agent-surface'
import { useMobileDefaultSessionViewPreference } from './use-mobile-default-session-view-preference'

const viewKey = 'orca:defaultSessionView'
const pickKey = 'orca:newAgentSurface'
const stored = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => stored.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      stored.set(key, value)
    })
  }
}))

let settings: ReturnType<typeof useMobileDefaultSessionViewPreference>
let renderer: ReactTestRenderer | undefined
function Settings() {
  settings = useMobileDefaultSessionViewPreference()
  return null
}

async function mountSettings() {
  await act(async () => {
    renderer = create(createElement(Settings))
  })
}

function unmountSettings() {
  act(() => renderer?.unmount())
  renderer = undefined
}

afterEach(() => {
  unmountSettings()
  stored.clear()
  vi.clearAllMocks()
})

it.each([
  [null, null, 'terminal'],
  [null, 'terminal', 'terminal'],
  [null, 'chat', 'chat'],
  ['terminal', null, 'terminal'],
  ['terminal', 'terminal', 'terminal'],
  ['terminal', 'chat', 'chat'],
  ['chat', null, 'chat'],
  ['chat', 'terminal', 'terminal'],
  ['chat', 'chat', 'chat']
])(
  'Settings reads view %s and launch pick %s as %s without seeding a pick',
  async (view, pick, expected) => {
    if (view) {
      stored.set(viewKey, view)
    }
    if (pick) {
      stored.set(pickKey, pick)
    }
    expect(await loadSettingsDefaultSessionView()).toBe(expected)
    expect(await loadNewAgentSurface()).toBe(pick)
    expect(AsyncStorage.setItem).not.toHaveBeenCalled()
  }
)

async function codexDefault() {
  return resolveNewTabAgentSurfaces({
    agents: ['codex'],
    chatAgents: new Set(['codex']),
    picked: await loadNewAgentSurface(),
    hostDefaults: { agentDefaultSurface: 'chat' }
  })?.nativeChatDefaultFor('codex')
}

it('replaces a remembered CLI launch and follows later sheet picks without changing legacy tabs', async () => {
  stored.set(viewKey, 'chat')
  stored.set(pickKey, 'terminal')
  await mountSettings()
  expect(settings.defaultView).toBe('terminal')
  expect(await codexDefault()).toBe(false)
  await act(async () => {
    settings.setDefaultView('chat')
  })
  expect(await codexDefault()).toBe(true)
  await act(() => saveNewAgentSurface('terminal'))
  expect(await codexDefault()).toBe(false)
  expect(settings.defaultView).toBe('terminal')
  expect(await loadDefaultSessionView()).toBe('chat')
})

it('follows the legacy default without a pick and stops listening to both keys on unmount', async () => {
  await mountSettings()
  await act(() => saveDefaultSessionView('chat'))
  expect(settings.defaultView).toBe('chat')
  expect(await codexDefault()).toBeUndefined()
  unmountSettings()
  vi.clearAllMocks()
  writeMirroredStorage(viewKey, 'terminal')
  writeMirroredStorage(pickKey, 'terminal')
  await Promise.resolve()
  expect(AsyncStorage.getItem).not.toHaveBeenCalled()
})

it('orders Settings, sheet and legacy writes and makes reads wait for all three', async () => {
  const writes = [
    saveSettingsDefaultSessionView('chat'),
    saveNewAgentSurface('terminal'),
    saveDefaultSessionView('terminal')
  ]
  expect(await Promise.all([loadNewAgentSurface(), loadDefaultSessionView()])).toEqual([
    'terminal',
    'terminal'
  ])
  await Promise.all(writes)
  expect(vi.mocked(AsyncStorage.setItem).mock.calls).toEqual([
    [pickKey, 'chat'],
    [viewKey, 'chat'],
    [pickKey, 'terminal'],
    [viewKey, 'terminal']
  ])
})

it('reconciles failed saves from the launch pick even when only the first write succeeded', async () => {
  await mountSettings()
  vi.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('failed pick'))
  await act(async () => {
    settings.setDefaultView('chat')
  })
  expect(settings.defaultView).toBe('terminal')
  vi.mocked(AsyncStorage.setItem)
    .mockImplementationOnce(async (key, value) => {
      stored.set(key, value)
    })
    .mockRejectedValueOnce(new Error('failed view'))
  await act(async () => {
    settings.setDefaultView('chat')
  })
  expect(settings.defaultView).toBe('chat')
  expect(await loadDefaultSessionView()).toBe('terminal')
})
