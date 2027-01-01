// A delete can take minutes. Its end may close the bot's Settings, never a screen opened meanwhile.
import { createElement, isValidElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useMobileBotDelete } from './use-mobile-bot-delete'

vi.mock('react-native', () => ({ Alert: { alert: () => {} } }))
vi.mock('../../components/sheets/ConfirmModal', () => ({ ConfirmModal: () => null }))
vi.mock('../../components/feedback/fail-toast', () => ({ failToast: () => {} }))
vi.mock('../../platform/haptics/haptics', () => ({ triggerError: () => {} }))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, text: string) => text,
  useMobileUiLocale: () => 'en'
}))

let answer = (_response: object): void => {}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a delete only calls sendRequest.
const client = {
  sendRequest: () => new Promise((resolve) => (answer = resolve))
} as unknown as RpcClient
const onDeleted = vi.fn()
const setSaving = vi.fn()
let confirm = (): void => {}
let renderer: ReactTestRenderer | null = null

function Settings({ shown, botId }: { shown: boolean; botId: string }) {
  const { question } = useMobileBotDelete({
    bot: makeTestBot({ id: botId }),
    client,
    hostName: 'Mac',
    hostKey: 'mac',
    shown,
    home: { folderPath: null, onDeleted },
    setSaving,
    showToast: () => {},
    page: null
  })
  if (isValidElement<{ onConfirm: () => void }>(question)) {
    confirm = question.props.onConfirm
  }
  return null
}

const show = (shown: boolean, botId = 'scout') =>
  act(() => renderer?.update(createElement(Settings, { shown, botId })))

async function deleteWhile(meanwhile: () => void): Promise<void> {
  act(() => {
    renderer = create(createElement(Settings, { shown: true, botId: 'scout' }))
  })
  act(() => confirm())
  meanwhile()
  await act(async () => answer({ id: '1', ok: true, result: { deleted: true } }))
  expect(setSaving).toHaveBeenLastCalledWith(false)
}

afterEach(() => {
  act(() => renderer?.unmount())
  onDeleted.mockClear()
  setSaving.mockClear()
})

it('leaves the Settings of a deleted bot, also when they were left and opened again', async () => {
  await deleteWhile(() => {
    show(false)
    show(true)
  })
  expect(onDeleted).toHaveBeenCalledOnce()
})

it.each([
  ['another screen over it', () => show(false)],
  ['another bot in its place', () => show(true, 'other')],
  ['the page closed', () => act(() => renderer?.unmount())]
])('stays where the person went: %s', async (_case, meanwhile) => {
  await deleteWhile(meanwhile)
  expect(onDeleted).not.toHaveBeenCalled()
})
