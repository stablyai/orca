import { useLayoutEffect } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { Translate } from '../../../../i18n/mobile-i18n'

vi.mock('react-native', () => ({
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) },
  AppState: { addEventListener: () => ({ remove() {} }) },
  Platform: { OS: 'ios', select: (x: Record<string, unknown>) => x.ios ?? x.default },
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  useColorScheme: () => 'light'
}))
vi.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US' }] }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: () => Promise.resolve(null),
    setItem: () => Promise.resolve(),
    removeItem: () => Promise.resolve()
  }
}))

const { MobileNativeChatLaunchedTasksProvider, useMobileNativeChatLaunchedTask } =
  await import('./mobile-native-chat-launched-tasks')

const identityT: Translate = (_key, defaultValue) => defaultValue ?? ''

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

it('commits a newly mounted tool line with its task state on the first layout commit when both arrive together', () => {
  const committed: (string | null)[] = []
  function Consumer({ callId }: { callId: string }): null {
    const words = useMobileNativeChatLaunchedTask(callId, identityT)?.words ?? null
    useLayoutEffect(() => {
      committed.push(words)
    })
    return null
  }

  act(() => {
    tree = create(
      <MobileNativeChatLaunchedTasksProvider rows={[]}>
        {null}
      </MobileNativeChatLaunchedTasksProvider>
    )
  })

  const rows: NativeChatMessage[] = [
    {
      id: 'tool-1',
      role: 'assistant',
      blocks: [
        { type: 'tool-call', name: 'Bash', callId: 'call-1', input: { command: 'pnpm dev' } }
      ],
      timestamp: 1_000,
      source: 'transcript'
    },
    {
      id: 'bg-1',
      role: 'assistant',
      blocks: [
        {
          type: 'background-task',
          taskId: 'bg-1',
          kind: 'command',
          label: 'pnpm dev',
          state: 'working',
          parentToolUseId: 'call-1',
          startedAt: 1_000
        }
      ],
      timestamp: 1_001,
      source: 'transcript'
    }
  ]

  act(() => {
    tree!.update(
      <MobileNativeChatLaunchedTasksProvider rows={rows}>
        <Consumer callId="call-1" />
      </MobileNativeChatLaunchedTasksProvider>
    )
  })

  expect(committed).toEqual(['working'])
})
