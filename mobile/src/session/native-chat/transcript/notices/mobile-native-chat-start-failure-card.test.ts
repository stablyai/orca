// A failed start's line is the only place its words are read, so cutting it would lose the one step that helps.
import { createInstance } from 'i18next'
import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import de from '../../../../i18n/locales/de.json'
import { translate, type Translate } from '../../../../i18n/mobile-i18n'

const language = vi.hoisted((): { t: unknown } => ({ t: null }))

vi.mock('react-native', () => ({
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) },
  Platform: { OS: 'ios', select: (options: { ios?: unknown }) => options.ios },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T>(styles: T): T => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  useColorScheme: () => 'light'
}))
vi.mock('react-native-svg', () => ({
  Svg: 'Svg',
  Circle: 'Circle',
  Line: 'Line',
  Path: 'Path'
}))
vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => language.t
}))
vi.mock('../messages/MobileNativeChatEventSheet', () => ({
  MobileNativeChatEventSheet: ({ visible, children }: { visible: boolean; children: ReactNode }) =>
    visible ? createElement('Sheet', null, children) : null
}))
vi.mock('../message-content/MobileNativeChatLongPressContent', () => ({
  MobileNativeChatLongPressContent: 'LongPress'
}))
// Other kinds of notice, which these rows never draw.
vi.mock('../bot-cards/mobile-native-chat-bot-cards', () => ({
  mobileNativeChatBotCard: () => null
}))
vi.mock('./MobileNativeChatBotNotice', () => ({
  MobileNativeChatBotNotice: () => null,
  mobileNativeChatIsBotNotice: () => false
}))
vi.mock('../message-content/MobileNativeChatMarkdown', () => ({
  MobileNativeChatMarkdown: 'Markdown'
}))
vi.mock('../../input/tasks/MobileNativeChatTaskList', () => ({ MobileNativeChatChecklist: 'List' }))
vi.mock('../MobileNativeChatAutomationResultRow', () => ({
  MobileNativeChatAutomationResultRow: 'Automation'
}))
vi.mock('../kit/MobileNativeChatCard', () => ({ MobileNativeChatCard: 'Card' }))
vi.mock('./MobileNativeChatUsageLimitStatus', () => ({ MobileNativeChatUsageLimitCard: 'Usage' }))
vi.mock('./MobileNativeChatModelCliTooOldCard', () => ({
  MobileNativeChatModelCliTooOldCard: 'TooOld'
}))
vi.mock('./antigravity-verification-action', () => ({ antigravityVerificationAction: () => null }))

import { MobileNativeChatNoticeContext } from './mobile-native-chat-notice-context'
import { MobileNativeChatNoticeRow } from './MobileNativeChatNoticeRow'

const STORAGE =
  "Claude couldn't start. Orca has no storage space left on the computer running this chat. Free some up, then send your message again."

let rendered: ReactTestRenderer | null = null

afterEach(() => {
  act(() => rendered?.unmount())
  rendered = null
})

const drawn = (root: ReactTestInstance, type: string) =>
  root.findAll((node) => String(node.type) === type)

const words = (node: ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(words).join('')

function draw(text: string, failure?: AgentSessionFailureFact, t: Translate = translate) {
  language.t = t
  act(() => {
    rendered = create(
      createElement(
        MobileNativeChatNoticeContext.Provider,
        { value: { hostName: 'MacBook Pro', agentName: 'Claude' } },
        createElement(MobileNativeChatNoticeRow, {
          blocks: [{ type: 'text', text, tone: 'error', failure }],
          fontScale: 1
        })
      )
    )
  })
  const root = rendered!.root
  const row = drawn(root, 'Pressable')[0]
  const line = drawn(row, 'Text')[0]
  return {
    line: words(line),
    rows: line.props.numberOfLines,
    tappable: row.props.disabled === false,
    openSheet() {
      act(() => row.props.onPress())
      return drawn(drawn(root, 'Sheet')[0], 'Text').map(words)
    }
  }
}

it("opens only the facts from a failed start's whole line", () => {
  const card = draw('Claude stopped before it finished starting. Send your message to try again.', {
    kind: 'providerStartFailed',
    detail: { text: '(code 1)\nError: Invalid settings', audience: 'log' }
  })
  expect(card.line).toBe("Claude couldn't start. Send your message to try again.")
  expect(card.openSheet()).toEqual([
    'Claude exited while starting (code 1).\nError: Invalid settings'
  ])
  expect(card.rows).toBeUndefined()
})

it('shows a long German line whole, with no sheet when there are no facts', async () => {
  const catalog = createInstance()
  await catalog.init({
    lng: 'de',
    resources: { de: { translation: de } },
    interpolation: { escapeValue: false }
  })
  const card = draw(
    STORAGE,
    { kind: 'startFailed', startProblem: { reason: 'storageFull' } },
    (key, _fallback, options) => catalog.t(key, options)
  )
  expect(card.line).toBe(
    'Claude konnte nicht gestartet werden. Gib Speicherplatz auf MacBook Pro frei.'
  )
  expect(card).toMatchObject({ rows: undefined, tappable: false })
})

it('still opens any other notice with its own sentence first', () => {
  const long = 'The provider stopped this reply because its service is overloaded. '
    .repeat(2)
    .trim()
  const cut = draw(long)
  expect(cut.rows).toBe(3)
  expect(cut.openSheet()).toEqual([long])
  act(() => rendered?.unmount())

  const unknown = 'Claude stopped before it finished starting. Update Orca, then send it again.'
  const detail = { text: 'boom', audience: 'person' } as const
  expect(draw(unknown, { kind: 'providerStartFailed', detail }).openSheet()).toEqual([
    unknown,
    'boom'
  ])
})
