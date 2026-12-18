import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { loadDefaultSessionView, loadNewAgentSurface } from '../storage/session-view-preferences'
import { DefaultAgentViewCard } from './default-agent-view-card'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  Pressable: 'Pressable',
  Text: 'Text',
  View: 'View',
  StyleSheet: { create: (styles: unknown) => styles }
}))
vi.mock('../components/motion/css-transition', () => ({ MotionView: 'MotionView' }))
vi.mock('../platform/accessibility/use-reduced-motion', () => ({ useReduceMotion: () => false }))
vi.mock('@react-native-async-storage/async-storage', () => {
  const stored = new Map<string, string>()
  return {
    default: {
      getItem: async (key: string) => stored.get(key) ?? null,
      setItem: async (key: string, value: string) => {
        stored.set(key, value)
      }
    }
  }
})

it('keeps the selected radio and description in sync with both saved defaults', async () => {
  let renderer: ReactTestRenderer
  await act(async () => {
    renderer = create(<DefaultAgentViewCard />)
  })
  const radio = (label: string) =>
    renderer.root.findByProps({ accessibilityRole: 'radio', accessibilityLabel: label })
  const check = (chat: boolean) => {
    expect(radio('Chat UI').props['aria-checked']).toBe(chat)
    expect(radio('TUI').props['aria-checked']).toBe(!chat)
    expect(
      renderer.root.findByProps({
        children: chat ? 'Read formatted messages and code.' : 'Control the agent in the terminal.'
      })
    ).toBeDefined()
  }
  check(false)
  await act(async () => radio('Chat UI').props.onPress())
  check(true)
  expect(await loadNewAgentSurface()).toBe('chat')
  expect(await loadDefaultSessionView()).toBe('chat')
  await act(async () => radio('TUI').props.onPress())
  check(false)
  expect(await loadNewAgentSurface()).toBe('terminal')
  expect(await loadDefaultSessionView()).toBe('terminal')
  act(() => renderer.unmount())
})
