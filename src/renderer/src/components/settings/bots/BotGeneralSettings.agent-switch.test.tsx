// @vitest-environment happy-dom
// Saving on an agent click replaces a bot's agent and drops its pinned model before one is picked.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  ConfirmationDialogContext,
  type ConfirmationDialogOptions
} from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '@/components/ui/tooltip'
// Loads the lazy popup up front, so opening the picker never waits on its first import.
import '@/components/agent/AgentLaunchPickerPopupBody'
import type { AgentPickerEntry } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { BotAgentSettings } from './BotGeneralSettings'

const host = vi.hoisted(() => {
  const entry = (
    agent: 'codex' | 'claude' | 'opencode',
    label: string,
    models: { id: string; label: string }[]
  ): AgentPickerEntry => ({
    agent,
    label,
    rows: [{ kind: 'chat', agent }],
    surfaces: ['chat'],
    defaultSurface: 'chat',
    terminal: {},
    structured: {},
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: models.map((model) => ({ ...model, isDefault: false, efforts: [] }))
    },
    catalogRead: 'settled'
  })
  const entries = [
    entry('codex', 'Codex', [{ id: 'gpt-6-sol', label: 'GPT-6-Sol' }]),
    entry('claude', 'Claude', [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }]),
    entry('opencode', 'OpenCode', [])
  ]
  const agents = ['codex', 'claude', 'opencode'] as const
  const menu = {
    model: {
      state: 'settled' as const,
      rows: entries.flatMap((item) => item.rows),
      detection: {
        detectedIds: [...agents],
        isLoading: false,
        isRefreshing: false,
        detectionFailed: false,
        needsServerUpdate: false,
        refresh: async () => [...agents]
      }
    },
    choices: [...agents],
    defaultAgent: undefined
  }
  return { entries, menu }
})
vi.mock('@/components/agent/use-agent-launch-picker-inventory', () => ({
  useAgentLaunchPickerInventory: () => host.entries
}))
vi.mock('@/components/bots/settings-view/use-bot-agent-choices', () => ({
  useBotAgentMenu: () => host.menu
}))
vi.mock('./use-bot-settings-model', () => ({ useBotSettingsModel: () => undefined }))

afterEach(cleanup)

async function openPicker() {
  const confirm = vi.fn(async (_options: ConfirmationDialogOptions) => true)
  const update = vi.fn(async () => null)
  const bot = makeTestBot({ name: 'Scout', agent: 'codex', launch: { model: 'gpt-6-sol' } })
  render(
    <TooltipProvider>
      <ConfirmationDialogContext.Provider value={confirm}>
        <BotAgentSettings bot={bot} update={update} />
      </ConfirmationDialogContext.Provider>
    </TooltipProvider>
  )
  fireEvent.pointerDown(screen.getByRole('button', { name: /^Select agent, Codex/ }), {
    button: 0,
    ctrlKey: false,
    pointerType: 'mouse'
  })
  await screen.findByRole('option', { name: 'GPT-6-Sol' })
  return { confirm, update }
}

it('keeps the bot on its agent until a model of another agent is picked and confirmed', async () => {
  const { confirm, update } = await openPicker()

  fireEvent.click(screen.getByRole('tab', { name: 'Claude' }))
  const model = await screen.findByRole('option', { name: 'Opus 5.5' })
  expect(confirm).not.toHaveBeenCalled()
  expect(update).not.toHaveBeenCalled()

  fireEvent.click(model)
  await vi.waitFor(() =>
    expect(update.mock.calls).toEqual([[{ agent: 'claude', launch: { model: 'claude-opus-5-5' } }]])
  )
  expect(confirm.mock.calls[0]?.[0].title).toBe('Switch Scout to Claude · Opus 5.5?')
})

it('still switches to an agent that lists no models', async () => {
  const { confirm, update } = await openPicker()

  fireEvent.click(screen.getByRole('tab', { name: 'OpenCode' }))
  fireEvent.click(await screen.findByRole('option', { name: 'OpenCode default' }))
  await vi.waitFor(() => expect(update.mock.calls).toEqual([[{ agent: 'opencode', launch: null }]]))
  expect(confirm.mock.calls[0]?.[0].title).toBe('Switch Scout to OpenCode?')
})
