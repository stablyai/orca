// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import { BotFeishuQrFields } from './BotFeishuQrFields'
import { BotFeishuQrSetup } from './BotFeishuQrSetup'

const { call } = vi.hoisted(() => ({ call: vi.fn() }))

vi.mock('./feishu-local-client', () => ({ feishuCall: call }))
vi.mock('qrcode/lib/browser', () => ({
  default: { toDataURL: vi.fn(() => new Promise(() => {})) }
}))

const AUTH_URL = 'https://accounts.feishu.cn/open-apis/authen/v1/qr?code=1'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the setup reads only the bot's id and host.
const BOT = { id: 'bot-1', hostId: 'local' } as unknown as Bot
const cancels: string[] = []

beforeEach(() => {
  cancels.length = 0
  call.mockReset()
  call.mockImplementation(
    async (_bot: unknown, method: string, params?: { sessionId?: string }) => {
      if (method === 'qrBegin') {
        return { ok: true, sessionId: 'session_1', authUrl: AUTH_URL, expireIn: 60 }
      }
      if (method === 'qrStatus') {
        return { status: 'waiting' }
      }
      if (method === 'qrCancel') {
        cancels.push(params?.sessionId ?? '')
        return { cancelled: true }
      }
      throw new Error(`Unexpected Feishu call: ${method}`)
    }
  )
})

afterEach(cleanup)

function setup(bot: Bot): React.JSX.Element {
  return (
    <BotFeishuQrSetup
      bot={bot}
      dmAllowlist={null}
      group={null}
      autoStart
      disabled={false}
      onOpen={() => {}}
      onOpenApp={() => {}}
    />
  )
}

it('keeps a waiting QR session when the bot list refreshes with a new object', async () => {
  const { rerender } = render(setup(BOT))
  await screen.findByRole('button', { name: 'Cancel authorization' })

  rerender(setup({ ...BOT }))

  expect(cancels).toEqual([])
})

it('does not report a QR render failure while rendering is pending', () => {
  render(
    <BotFeishuQrFields
      view={{ kind: 'waiting', authUrl: AUTH_URL, expireIn: 60 }}
      disabled={false}
      onShow={() => {}}
      onOpen={() => {}}
      onOpenApp={() => {}}
      onCancel={() => {}}
      onRetry={() => {}}
    />
  )

  expect(
    screen.queryByText('The QR code could not be drawn. Copy the authorization link instead.')
  ).toBeNull()
  expect(screen.queryByRole('textbox', { name: 'Authorization link' })).toBeNull()
})
