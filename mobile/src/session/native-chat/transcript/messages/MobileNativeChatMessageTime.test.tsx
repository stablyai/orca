import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { activateMobileUiLocale } from '../../../../i18n/mobile-i18n'
import { useMobileNativeChatMessageTimeLabel } from './MobileNativeChatMessageTime'

vi.mock('react-native', () => ({ Text: 'Text' }))
vi.mock('../../../../theme/themed-styles', () => ({ themedStyleSheet: () => ({}) }))
vi.mock('./mobile-native-chat-message-styles', () => ({ chatMetaType: () => ({}) }))
vi.mock('../../../../hooks/use-now', () => ({
  useSharedNowSnapshot: (_interval: number, snapshot: (now: number) => unknown) =>
    snapshot(new Date(2026, 4, 12, 0, 5).getTime())
}))

const at = new Date(2026, 4, 11, 23, 55).getTime()
const today = new Date(2026, 4, 12, 0, 1).getTime()
const older = new Date(2026, 4, 10, 12).getTime()
let renderer: ReactTestRenderer | undefined

afterEach(async () => {
  act(() => renderer?.unmount())
  renderer = undefined
  await activateMobileUiLocale('en')
})

const cases = [
  ['de', 'Gestern', 'gestern'],
  ['es', 'Ayer', 'ayer'],
  ['fr', 'Hier', 'hier'],
  ['pt', 'Ontem', 'ontem'],
  ['en', 'Yesterday', 'yesterday'],
  ['ru', 'Вчера', 'вчера'],
  ['tr', 'Dün', 'dün']
] as const

it.each(cases)('uses the %s sentence form only after since', async (locale, day, word) => {
  await activateMobileUiLocale(locale)
  function Probe(): null {
    const since = useMobileNativeChatMessageTimeLabel(at, 'since')
    const compact = useMobileNativeChatMessageTimeLabel(at, true)
    const ordinary = useMobileNativeChatMessageTimeLabel(at)
    const clock = useMobileNativeChatMessageTimeLabel(today, 'since')
    const normalClock = useMobileNativeChatMessageTimeLabel(today, true)
    const date = useMobileNativeChatMessageTimeLabel(older, 'since')
    const normalDate = useMobileNativeChatMessageTimeLabel(older, true)
    expect(since?.short).toBe(word)
    expect(compact?.short).toBe(day)
    expect(ordinary?.short.startsWith(`${day} `)).toBe(true)
    expect(ordinary?.full).toBeTruthy()
    expect(since?.full).toBe(ordinary?.full)
    expect(compact?.full).toBe(ordinary?.full)
    expect(clock).toEqual(normalClock)
    expect(date).toEqual(normalDate)
    return null
  }
  act(() => {
    renderer = create(createElement(Probe))
  })
})
