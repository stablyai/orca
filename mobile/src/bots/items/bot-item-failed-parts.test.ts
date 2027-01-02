// Failed parts of a bot's item on the phone: older activity stays failed while its retry is out, and a
// comment that may have arrived never offers Retry, which could post it twice.
import { createElement, type ReactElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import {
  createFakeRpcClient,
  type FakeRpcClient
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { MobileBotItemUnsentLine } from './MobileBotItemUnsentLine'
import { usePhoneBotItemView, type PhoneBotItemView } from './use-phone-bot-item-view'

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  Text: 'Text',
  View: 'View',
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) },
  Platform: { OS: 'ios', select: (options: { ios?: unknown }) => options.ios },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 }
}))
vi.mock('lucide-react-native', () => ({ CircleAlert: 'CircleAlert' }))
vi.mock('../../components/feedback/LoadingSpinner', () => ({ LoadingSpinner: 'LoadingSpinner' }))

const FIXED_NOW = 1_700_000_000_000

let renderer: ReactTestRenderer | null = null
async function show(element: ReactElement): Promise<void> {
  await act(async () => {
    if (renderer) {
      renderer.update(element)
    } else {
      renderer = create(element)
    }
  })
}
afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = null
  vi.useRealTimers()
})

const words = (): string[] =>
  renderer!.root
    .findAll((node) => String(node.type) === 'Text')
    .map((node) => String(node.props.children))

async function answer(client: FakeRpcClient, at: number, earlierCursor?: string): Promise<void> {
  await act(async () =>
    client.requests[at]!.resolve({
      id: `rpc-${at}`,
      ok: true,
      result: { item: makeTestBotItem(1), events: [], ...(earlierCursor ? { earlierCursor } : {}) },
      _meta: { runtimeId: 'r1' }
    })
  )
}

it('keeps older activity failed while Retry reads again, even reopened mid-read, then recovers', async () => {
  const client = createFakeRpcClient()
  let view: PhoneBotItemView | null = null
  function Harness() {
    view = usePhoneBotItemView({
      client,
      itemKey: 'k',
      uid: 'uid-1',
      row: makeTestBotItem(1),
      reads: 0,
      isNew: () => false,
      onRead: () => {}
    })
    return null
  }
  await show(createElement(Harness))
  await answer(client, 0, 'e5')
  await act(async () => view!.loadEarlier())
  await act(async () => view!.loadEarlier())
  await act(async () => client.requests[1]!.reject(new Error('Stale failure.')))
  expect(view).toMatchObject({ earlierFailed: false, loadingEarlier: true })
  await act(async () => client.requests[2]!.reject(new Error('No answer.')))
  expect(view).toMatchObject({ earlierFailed: true, loadingEarlier: false })
  await act(async () => view!.loadEarlier())
  expect(view).toMatchObject({ earlierFailed: true, loadingEarlier: true })
  await show(createElement(Harness, { key: 'reopened' }))
  await answer(client, 4, 'e5')
  expect(view).toMatchObject({ earlierFailed: true, loadingEarlier: false })
  await act(async () => view!.loadEarlier())
  expect(view).toMatchObject({ earlierFailed: true, loadingEarlier: true })
  await answer(client, 5)
  expect(view).toMatchObject({ earlierFailed: false, loadingEarlier: false, hasEarlier: false })
})

it('offers Retry on an unsent comment, but only Discard on one that may have arrived', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(FIXED_NOW)
  await show(
    createElement(MobileBotItemUnsentLine, { notice: { kind: 'failure', canRetry: true } })
  )
  expect(words()).toEqual(['Not sent', 'Retry', 'Discard'])
  await show(
    createElement(MobileBotItemUnsentLine, {
      notice: { kind: 'sending', showAt: FIXED_NOW + 60_000, retry: true }
    })
  )
  expect(words()).toEqual(['Not sent', 'Retry'])
  await show(
    createElement(MobileBotItemUnsentLine, { notice: { kind: 'failure', canRetry: false } })
  )
  expect(words()).toEqual(['May have arrived.', 'Discard'])
})
