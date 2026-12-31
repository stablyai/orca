import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import type { MobileRefusedModel } from './use-mobile-refused-model'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('lucide-react-native', () => ({
  AlertTriangle: 'AlertTriangle',
  CircleCheck: 'CircleCheck'
}))
vi.mock('react-native', () => ({
  AppState: { addEventListener: vi.fn() },
  Platform: { OS: 'ios', select: (map: Record<string, unknown>) => map.ios ?? map.default },
  Pressable: 'Pressable',
  StyleSheet: { create: <T>(styles: T): T => styles, hairlineWidth: 1, flatten: (s: unknown) => s },
  Text: 'Text',
  View: 'View'
}))
vi.mock('./MobileNativeChatHostStatusRow', () => ({
  mobileAgentCliUpdateLabel: (run: { phase: string } | null) => (run ? 'Try again' : 'Update')
}))
vi.mock('../kit/MobileNativeChatCard', () => ({ MobileNativeChatCard: 'Card' }))
vi.mock('../messages/MobileNativeChatEventSheet', () => ({
  MobileNativeChatEventSheet: ({ visible, children }: { visible: boolean; children: unknown }) =>
    visible ? createElement('Sheet', null, children as never) : null
}))
const say = vi.hoisted(
  () =>
    (_key: string, english: string, values: Record<string, string> = {}) =>
      english.replace(/\{\{(\w+)\}\}/g, (_, name: string) => values[name]!)
)
vi.mock('../../../../i18n/use-mobile-translation', () => ({ useMobileTranslation: () => say }))

import { MobileNativeChatModelCliTooOldCard } from './MobileNativeChatModelCliTooOldCard'
import { MobileNativeChatNoticeContext } from './mobile-native-chat-notice-context'
import { noticeLineText } from './native-chat-notice-line-text'

const CLAUDE = { model: 'Opus 5.5', agent: 'claude', minVersion: '2.1.280' } as const
const CODEX = { model: 'GPT-6.3 Astra', agent: 'codex', cliVersion: '0.170.0' } as const
const ROW = 'refused'

let renderer: ReactTestRenderer
afterEach(() => act(() => renderer.unmount()))

const words = (node: ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(words).join('')

function shown(
  tooOld: typeof CLAUDE | typeof CODEX,
  refused: Partial<MobileRefusedModel> = {},
  hostName: string | null = 'studio'
): string {
  const refusedModel: MobileRefusedModel = {
    rowId: ROW,
    tooOld,
    updated: false,
    offer: null,
    run: null,
    start: null,
    sendAgain: null,
    goingOn: false,
    onSeen: () => {},
    ...refused
  }
  act(() => {
    renderer = create(
      createElement(
        MobileNativeChatNoticeContext.Provider,
        { value: { hostName, refusedModel } },
        createElement(MobileNativeChatModelCliTooOldCard, { tooOld, rowId: ROW, fontScale: 1 })
      )
    )
  })
  return words(renderer.root)
}

it('says which agent needs an update, and what to do once it landed', () => {
  const press = { disabled: false, onPress: () => {} }
  expect(shown(CLAUDE, { start: press })).toBe('Opus 5.5 needs a Claude update.Update')
  expect(shown(CODEX)).toBe('GPT-6.3 Astra needs a Codex update.')
  expect(shown(CLAUDE, { updated: true, goesOn: 'unsent', sendAgain: press })).toBe(
    'Claude updated.Send again'
  )
  expect(shown(CLAUDE, { updated: true, goesOn: 'turn' })).toBe(
    'Claude updated. Send a message to continue.'
  )
  expect(shown(CLAUDE, { updated: true })).toBe(
    'Claude updated. Start a new chat to use the new version.'
  )
  expect(shown(CODEX, { updated: true })).toBe('Codex updated. Send again.')
})

// Older hosts saved these sentences in the chat itself.
it.each([
  [CLAUDE, 'Opus 5.5 requires Claude Code 2.1.280 or later.', 'Opus 5.5 needs a Claude update.'],
  [CODEX, 'GPT-6.3 Astra requires a newer Codex CLI.', 'GPT-6.3 Astra needs a Codex update.']
] as const)('reads a saved %o row in the new words', (cliTooOld, text, expected) => {
  const failure = agentSessionFailureFact('modelUnavailable', { cliTooOld })
  const notice = { type: 'text', tone: 'error', text, failure } as const
  expect(noticeLineText(notice, { hostName: null }, say as never)).toBe(expected)
})

const UNWRITABLE =
  "Orca can't update Claude Code: it's installed in /usr/local/lib, which this account can't write to. Update it with the tool that installed it."

it.each([
  [UNWRITABLE, UNWRITABLE],
  [undefined, 'brew upgrade --cask claude-code'],
  [undefined, 'winget upgrade Anthropic.ClaudeCode']
])('opens why Orca cannot update with a tap (%s, %s)', (message, command) => {
  const offer = {
    agent: 'claude',
    installedVersion: '2.1.278',
    latestVersion: '2.1.354',
    runnable: false,
    command,
    ...(message ? { message } : {})
  } as const
  const line =
    "Opus 5.5 needs a Claude update.\nOrca can't update it on studio. Choose another model to continue."
  expect(shown(CLAUDE, { offer })).toBe(line)
  const [row, ...others] = renderer.root.findAll((node) => String(node.type) === 'Pressable')
  expect(others).toEqual([])
  act(() => row!.props.onPress())
  const sheet = renderer.root.find((node) => String(node.type) === 'Sheet')
  expect(sheet.children.map(words)).toEqual([line, message ?? command])
  expect(shown(CLAUDE, { offer }, null)).toContain("can't update it on the remote server.")
})
