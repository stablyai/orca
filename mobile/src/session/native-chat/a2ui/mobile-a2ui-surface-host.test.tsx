// The mount at the mermaid mirror: a closed ```a2ui fence under the gate renders the vendored
// engine's surface tree; a gate-off, open-fence or malformed one renders the code block.
import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileMarkdown } from '../../../components/markdown/MobileMarkdown'
import type { A2uiWireMessage } from '../../../../../src/shared/native-chat/a2ui/native-chat-a2ui-schemas'
import {
  feedMobileA2uiEnvelopes,
  getMobileA2uiEngine,
  releaseMobileA2uiSession
} from './mobile-a2ui-engine-registry'
import { isMobileA2uiLanguage } from './mobile-a2ui-language'
import { mobileA2uiEnvelopeShim } from './mobile-a2ui-envelope-shim'
import { MobileNativeChatA2uiContext } from './mobile-native-chat-a2ui-context'
import { MobileNativeChatMessageOrderContext } from '../transcript/mobile-native-chat-message-order'
import { MobileNativeChatMarkdownRowKeyContext } from '../transcript/viewport/mobile-native-chat-disclosure-store'

const getImageSize = vi.hoisted(() => vi.fn())

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))

vi.mock('lucide-react-native', () => ({
  Check: 'Check',
  ChevronLeft: 'ChevronLeft',
  ChevronRight: 'ChevronRight',
  Copy: 'Copy',
  ExternalLink: 'ExternalLink',
  Image: 'Image',
  Square: 'Square',
  SquareCheck: 'SquareCheck',
  TextWrap: 'TextWrap'
}))

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Image: Object.assign('Image', { getSize: getImageSize }),
  Linking: { openURL: vi.fn() },
  Platform: { OS: 'ios', select: (map: Record<string, unknown>) => map.ios ?? map.default },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: {
    create: <T,>(styles: T): T => styles,
    hairlineWidth: 1,
    flatten: (s: unknown) => s
  },
  Text: 'Text',
  useColorScheme: () => 'light',
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
  View: 'View'
}))

// The vendored catalog's peers (uniwind, expo-symbols, expo-image, @expo/ui) are mocked
// setup-wide, like react-native-svg.

vi.mock('../../../components/mermaid/MermaidDiagram', () => ({
  MermaidDiagram: 'MermaidDiagram'
}))
// The code-block twin the fallback variants assert on; its syntax stack stays out of the render.
vi.mock('../../../components/markdown/blocks/MobileMarkdownCodeBlock', () => ({
  MobileMarkdownCodeBlock: 'MobileMarkdownCodeBlock'
}))
vi.mock('../../../components/motion/ImageFadeIn', () => ({ ImageFadeIn: () => null }))
vi.mock('../../../files/media/presentation/MobileImageViewer', () => ({
  MobileImageViewer: 'MobileImageViewer'
}))
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }))
vi.mock('expo-haptics', () => ({ impactAsync: vi.fn(), ImpactFeedbackStyle: { Light: 'light' } }))
vi.mock('../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))

const V1_CATALOG_ID = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'

const ORDER_SURFACE: A2uiWireMessage = {
  version: '1.0',
  createSurface: {
    surfaceId: 'order_summary',
    catalogId: V1_CATALOG_ID,
    components: [
      { id: 'root', component: 'Card', child: 'col' },
      { id: 'col', component: 'Column', children: ['headline', 'confirm_btn'] },
      { id: 'headline', component: 'Text', text: { '@path': '/summaryText' } },
      {
        id: 'confirm_btn',
        component: 'Button',
        child: 'confirm_label',
        action: {
          event: { name: 'confirm_order', context: { orderId: { '@path': '/orderId' } } }
        }
      },
      { id: 'confirm_label', component: 'Text', text: 'Confirm order' }
    ],
    dataModel: { orderId: 'ORD-4821', summaryText: '2 items ready' }
  }
}

const fence = (body: string): string => ['```a2ui', body, '```'].join('\n')

const BASIC_SOURCE = [
  'Your order is ready. A `json` fence beside the surface stays code:',
  '',
  '```json',
  '{"theme": "dark"}',
  '```',
  '',
  fence(JSON.stringify(ORDER_SURFACE))
].join('\n')

// An open fence mid-stream: the body so far is truncated JSON, so the fence renders as code.
const STREAMING_SOURCE = [
  'Streaming in — the fence is still open:',
  '',
  '```a2ui',
  `{"version":"1.0","createSurface":{"surfaceId":"live","catalogId":"${V1_CATALOG_ID}",`,
  '"components":[{"id":"root","component":"Text","text":"still arr'
].join('\n')

const MALFORMED_SOURCE = [
  'The agent emitted broken JSON:',
  '',
  '```a2ui',
  '{"version":"1.0","createSurface":{"surfaceId":"broken",',
  '```'
].join('\n')

const CREATE_SOURCE = [
  'First turn creates the surface:',
  '',
  fence(JSON.stringify(ORDER_SURFACE))
].join('\n')

const UPDATE_SOURCE = [
  'A later turn updates the same surface:',
  '',
  fence(
    JSON.stringify({
      version: '1.0',
      updateComponents: {
        surfaceId: 'order_summary',
        components: [{ id: 'headline', component: 'Text', text: 'Order shipped — on its way' }]
      }
    })
  )
].join('\n')

const REMOUNT_SOURCE = [
  'The same fence twice:',
  '',
  fence(
    JSON.stringify({
      version: '1.0',
      createSurface: {
        surfaceId: 'remount_surface',
        catalogId: V1_CATALOG_ID,
        components: [{ id: 'root', component: 'Text', text: { '@path': '/note' } }],
        dataModel: { note: 'still here' }
      }
    })
  )
].join('\n')

type Gate = { sessionId: string; sendAction?: (line: string) => void }

const mounted: ReactTestRenderer[] = []

function chatTree(
  content: string,
  gate: Gate | null,
  rowKey?: string,
  order?: number
): ReactTestRenderer {
  let renderer: ReactTestRenderer | null = null
  act(() => {
    renderer = create(
      createElement(
        MobileNativeChatMessageOrderContext.Provider,
        { value: order === undefined ? undefined : { space: 0, sequence: order, index: 0 } },
        createElement(
          MobileNativeChatMarkdownRowKeyContext.Provider,
          { value: rowKey },
          createElement(
            MobileNativeChatA2uiContext.Provider,
            {
              value:
                gate === null
                  ? null
                  : { sessionId: gate.sessionId, sendAction: gate.sendAction ?? (() => {}) }
            },
            createElement(MobileMarkdown, { content })
          )
        )
      )
    )
  })
  mounted.push(renderer!)
  return renderer!
}

const textNodes = (tree: ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll((node) => String(node.type) === 'Text')

const rendersText = (tree: ReactTestRenderer, text: string): boolean =>
  textNodes(tree).some((node) => node.children.includes(text))

const buttons = (tree: ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === 'button'
  )

const codeBlocks = (tree: ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll((node) => String(node.type) === 'MobileMarkdownCodeBlock')

afterEach(() => {
  for (const tree of mounted) {
    act(() => tree.unmount())
  }
  mounted.length = 0
  getImageSize.mockReset()
})

describe('mobile a2ui surface host', () => {
  it('mounts the surface for a closed a2ui fence with the gate on', () => {
    const tree = chatTree(BASIC_SOURCE, { sessionId: 'fence-session' })
    // The bound value proves platform resolution: Text resolved {"@path": "/summaryText"}.
    expect(rendersText(tree, '2 items ready')).toBe(true)
    expect(rendersText(tree, 'Confirm order')).toBe(true)
    expect(buttons(tree)).toHaveLength(1)
  })

  it('renders a gate-off fence as a code block', () => {
    const tree = chatTree(BASIC_SOURCE, null)
    expect(codeBlocks(tree).length).toBeGreaterThan(0)
    expect(rendersText(tree, '2 items ready')).toBe(false)
    expect(buttons(tree)).toHaveLength(0)
  })

  it('keeps an open fence mid-stream as code', () => {
    const tree = chatTree(STREAMING_SOURCE, { sessionId: 'stream-session' })
    expect(codeBlocks(tree).length).toBeGreaterThan(0)
    expect(rendersText(tree, 'still arriving')).toBe(false)
  })

  it('falls back to code for a malformed fence without throwing', () => {
    const tree = chatTree(MALFORMED_SOURCE, { sessionId: 'malformed-session' })
    expect(codeBlocks(tree).length).toBeGreaterThan(0)
    expect(rendersText(tree, 'broken')).toBe(false)
  })

  it('lands a later turn\u2019s updateComponents on the live surface', () => {
    const gate: Gate = { sessionId: 'update-session' }
    const created = chatTree(CREATE_SOURCE, gate)
    expect(rendersText(created, '2 items ready')).toBe(true)
    chatTree(UPDATE_SOURCE, gate)
    expect(rendersText(created, 'Order shipped — on its way')).toBe(true)
  })

  it('replays updates in transcript order when the rows mount out of sequence', () => {
    const gate: Gate = { sessionId: 'mobile-order-session' }
    const statusUpdate = (text: string): string =>
      fence(
        JSON.stringify({
          version: '1.0',
          updateComponents: {
            surfaceId: 'order_summary',
            components: [{ id: 'headline', component: 'Text', text }]
          }
        })
      )
    // Row B mounts first; in the transcript A precedes B, so B is the update that must win.
    chatTree(statusUpdate('updated B'), gate, 'msg-b:text:0', 2)
    chatTree(statusUpdate('updated A'), gate, 'msg-a:text:0', 1)
    const created = chatTree(CREATE_SOURCE, gate, 'msg-c:text:0', 0)
    expect(rendersText(created, 'updated B')).toBe(true)
    expect(rendersText(created, 'updated A')).toBe(false)
  })

  it('feeds a later turn whose fence body matches an earlier turn\u2019s', () => {
    const gate: Gate = { sessionId: 'turn-repeat-session' }
    const created = chatTree(CREATE_SOURCE, gate)
    const statusUpdate = (text: string): string =>
      fence(
        JSON.stringify({
          version: '1.0',
          updateComponents: {
            surfaceId: 'order_summary',
            components: [{ id: 'headline', component: 'Text', text }]
          }
        })
      )
    chatTree(statusUpdate('ready'), gate, 'msg-1:text:0')
    expect(rendersText(created, 'ready')).toBe(true)
    chatTree(statusUpdate('pending'), gate, 'msg-2:text:0')
    expect(rendersText(created, 'pending')).toBe(true)
    // Identical body to turn 1: a source-only feed key would dedupe it and the surface
    // would still read pending.
    chatTree(statusUpdate('ready'), gate, 'msg-3:text:0')
    expect(rendersText(created, 'ready')).toBe(true)
    expect(rendersText(created, 'pending')).toBe(false)
  })

  it('renders only the surfaces the fence created', () => {
    const gate: Gate = { sessionId: 'ownership-session' }
    const textSurface = (surfaceId: string, text: string): string =>
      fence(
        JSON.stringify({
          version: '1.0',
          createSurface: {
            surfaceId,
            catalogId: V1_CATALOG_ID,
            components: [{ id: 'root', component: 'Text', text }]
          }
        })
      )
    const first = chatTree(textSurface('alpha_surface', 'alpha text'), gate)
    const second = chatTree(textSurface('beta_surface', 'beta text'), gate)
    // Each fence draws its own surface, not the session's whole list.
    expect(rendersText(first, 'alpha text')).toBe(true)
    expect(rendersText(first, 'beta text')).toBe(false)
    expect(rendersText(second, 'beta text')).toBe(true)
    expect(rendersText(second, 'alpha text')).toBe(false)
  })

  it('does not re-feed a remounted source, and a double feed would error', () => {
    const gate: Gate = { sessionId: 'remount-session' }
    const first = chatTree(REMOUNT_SOURCE, gate)
    expect(rendersText(first, 'still here')).toBe(true)
    act(() => first.unmount())
    const second = chatTree(REMOUNT_SOURCE, gate)
    const engine = getMobileA2uiEngine('remount-session', () => {})
    expect(engine.getErrors().some((error) => /already exists/.test(error.message))).toBe(false)
    expect(rendersText(second, 'still here')).toBe(true)

    // The control: the guard protects the shimmed feed, so a double shimmed feed is what
    // would throw — the second createSurface hits a live surfaceId.
    const control = getMobileA2uiEngine('control-session', () => {})
    const shimmed = mobileA2uiEnvelopeShim(ORDER_SURFACE)
    control.applyEnvelopes([...shimmed, ...shimmed])
    expect(control.getErrors().some((error) => /already exists/.test(error.message))).toBe(true)
  })

  it('keeps one engine per session', () => {
    const first = getMobileA2uiEngine('engine-alpha', () => {})
    expect(getMobileA2uiEngine('engine-alpha', () => {})).toBe(first)
    expect(getMobileA2uiEngine('engine-beta', () => {})).not.toBe(first)
  })

  it('releases the session on screen pop and rebuilds the surface on reopen', () => {
    const gate: Gate = { sessionId: 'pop-release-session' }
    const first = chatTree(REMOUNT_SOURCE, gate)
    expect(rendersText(first, 'still here')).toBe(true)
    const original = getMobileA2uiEngine('pop-release-session', () => {})
    expect(original.getSnapshot().surfaceIds).toContain('remount_surface')

    // The session screen's unmount: the overlay's release effect fires on pop and on session switch.
    act(() => first.unmount())
    releaseMobileA2uiSession('pop-release-session')

    expect(getMobileA2uiEngine('pop-release-session', () => {})).not.toBe(original)
    expect(original.getSnapshot().surfaceIds).toEqual([])

    const second = chatTree(REMOUNT_SOURCE, gate)
    expect(rendersText(second, 'still here')).toBe(true)
    expect(
      getMobileA2uiEngine('pop-release-session', () => {})
        .getErrors()
        .some((error) => /already exists/.test(error.message))
    ).toBe(false)
  })

  it('sends the button action envelope through sendAction', () => {
    const sendAction = vi.fn()
    const tree = chatTree(fence(JSON.stringify(ORDER_SURFACE)), {
      sessionId: 'action-session',
      sendAction
    })
    const [button] = buttons(tree)
    act(() => button!.props.onPress())
    expect(sendAction).toHaveBeenCalledTimes(1)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: vi.fn()'s call log is untyped; the action line is the string the sender received.
    const line = sendAction.mock.calls[0]![0] as string
    expect(line.includes('\n')).toBe(false)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: JSON.parse returns any; the shape is the v1.0 action envelope the test asserts on.
    const payload = JSON.parse(line) as {
      version: string
      action: {
        name: string
        surfaceId: string
        sourceComponentId?: string
        timestamp?: string
        context?: Record<string, unknown>
      }
    }
    expect(payload.version).toBe('1.0')
    expect(payload.action.name).toBe('confirm_order')
    expect(payload.action.surfaceId).toBe('order_summary')
    expect(payload.action.sourceComponentId).toBe('confirm_btn')
    expect(payload.action.context).toEqual({ orderId: 'ORD-4821' })
    expect(typeof payload.action.timestamp).toBe('string')
  })

  it('recognizes the a2ui fence language the way mermaid does', () => {
    expect(isMobileA2uiLanguage('a2ui')).toBe(true)
    expect(isMobileA2uiLanguage(' A2UI ')).toBe(true)
    expect(isMobileA2uiLanguage('json')).toBe(false)
    expect(isMobileA2uiLanguage(undefined)).toBe(false)
  })

  it('keeps a user-edited path when an unrelated update replays late', () => {
    const updateWith = (path: string, value: unknown): A2uiWireMessage => ({
      version: '1.0',
      updateDataModel: { surfaceId: 'order_summary', path, value }
    })
    const shim = (message: A2uiWireMessage) => mobileA2uiEnvelopeShim(message)
    const rank = (sequence: number) => ({ space: 0, sequence, index: 0 })
    getMobileA2uiEngine('draft-mobile-session', () => {})
    feedMobileA2uiEnvelopes('draft-mobile-session', shim(ORDER_SURFACE), rank(0))
    feedMobileA2uiEnvelopes('draft-mobile-session', shim(updateWith('/draft', 'seed')), rank(2))
    // The user's edit writes the same model path a binder writes; it is not a log entry.
    getMobileA2uiEngine('draft-mobile-session', () => {}).applyEnvelopes(
      shim(updateWith('/draft', 'edited'))
    )
    feedMobileA2uiEnvelopes('draft-mobile-session', shim(updateWith('/unrelated', 'x')), rank(1))
    const model = getMobileA2uiEngine('draft-mobile-session', () => {}).getSurface(
      'order_summary'
    )?.dataModel
    expect(model?.get('/draft')).toBe('edited')
    expect(model?.get('/unrelated')).toBe('x')
  })
})
