// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type { FeishuLocalState } from '../../../../../shared/bots/feishu-local'
import { BotFeishuDetailsScreen } from './BotFeishuDetailsScreen'

vi.mock('./feishu-local-client', () => ({
  feishuCall: vi.fn(),
  feishuSourceOwner: () => ({ kind: 'local' })
}))

afterEach(cleanup)

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the screen reads only the bot's id and host.
const BOT = { id: 'bot-1', hostId: 'local' } as unknown as Bot
const stateFor = (status: string): FeishuLocalState =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the screen branches on the status alone.
  ({ status }) as FeishuLocalState

it.each(['disconnect-failed', 'credentials-required', 'expired'] as const)(
  'disables rule editing while the connection is %s',
  (status) => {
    render(<BotFeishuDetailsScreen bot={BOT} state={stateFor(status)} onError={() => {}} />)

    expect(screen.getByLabelText('Direct message allowlist (optional)')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Save rules' })).toBeDisabled()
  }
)
