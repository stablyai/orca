// @vitest-environment happy-dom
// A bot's Settings > Agent: the real picker lists only the agents its host runs as it is now, keeps
// the bot's own agent in the field, and says under it why that agent can't run here.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AgentLaunchPicker } from '@/components/agent/AgentLaunchPicker'
import type { NewTabAgentMenuModel } from '@/components/agent/launch-menu/new-tab-agent-menu-model'
import type * as Inventory from '@/components/agent/use-agent-launch-picker-inventory'
import type { NewTabAgentMenuRow } from '../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import {
  agentPickerEntriesFromRows,
  type AgentPickerEntry
} from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { Bot, BotAgent } from '../../../../../shared/bot-types'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'

const host = vi.hoisted(() => {
  const state: { model: NewTabAgentMenuModel | undefined; disabledTuiAgents: string[] } = {
    model: undefined,
    disabledTuiAgents: []
  }
  return state
})

vi.mock('@/components/agent/launch-menu/use-new-tab-agent-menu-rows', () => ({
  useAgentMenuObservation: () => ({
    model: host.model,
    preferences: { disabledTuiAgents: host.disabledTuiAgents }
  })
}))
// The real inventory, with one model per agent so search can find (or not find) an agent's models.
vi.mock('@/components/agent/use-agent-launch-picker-inventory', async (importOriginal) => {
  const actual = await importOriginal<typeof Inventory>()
  const withModels = new WeakMap<AgentPickerEntry, AgentPickerEntry>()
  const modelFor = (entry: AgentPickerEntry): AgentPickerEntry => {
    const cached = withModels.get(entry)
    if (cached) {
      return cached
    }
    const next: AgentPickerEntry = {
      ...entry,
      catalog: {
        origin: 'probe',
        fetchedAt: 1,
        models: [
          {
            id: `${entry.agent}-turbo`,
            label: `${entry.agent} Turbo`,
            isDefault: true,
            efforts: []
          }
        ]
      },
      catalogRead: 'settled'
    }
    withModels.set(entry, next)
    return next
  }
  return {
    ...actual,
    useAgentLaunchPickerInventory: (
      ...args: Parameters<typeof actual.useAgentLaunchPickerInventory>
    ) => actual.useAgentLaunchPickerInventory(...args).map(modelFor)
  }
})
vi.mock('@/runtime/hosts/installation/use-managed-runtime-install', () => ({
  useManagedRuntimeInstall: () => ({ kind: 'inactive' })
}))
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  botHostTarget: () => ({ kind: 'local' })
}))
vi.mock('@/components/bots/bot-home-chat-confirm', () => ({
  useConfirmBotAgentSwitch: () => async () => true
}))
vi.mock('@/lib/bot-catalog', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openBotChat: async () => {}
}))
vi.mock('./use-bot-settings-model', () => ({ useBotSettingsModel: () => undefined }))

import { BotAgentSettings } from './BotGeneralSettings'

afterEach(cleanup)

function settledModel(rows: NewTabAgentMenuRow[], detectedIds: TuiAgent[]): NewTabAgentMenuModel {
  return {
    state: 'settled',
    rows,
    detection: {
      detectedIds,
      isLoading: false,
      detectionFailed: false,
      isRefreshing: false,
      needsServerUpdate: false,
      refresh: async () => []
    }
  }
}

function hostHas(rows: NewTabAgentMenuRow[], detectedIds: TuiAgent[], disabled: string[]): void {
  host.model = settledModel(rows, detectedIds)
  host.disabledTuiAgents = disabled
}

function renderSettings(agent: BotAgent, update = vi.fn(async (): Promise<Bot | null> => null)) {
  const bot = makeTestBot({ agent })
  return render(
    <TooltipProvider>
      <BotAgentSettings bot={bot} update={update} />
    </TooltipProvider>
  )
}

const trigger = () =>
  document.querySelector<HTMLButtonElement>('[data-agent-launch-picker-trigger]')!
const railAgents = () => screen.queryAllByRole('tab').map((tab) => tab.getAttribute('aria-label'))
const options = () => screen.queryAllByRole('option').map((option) => option.textContent ?? '')

async function openPicker(): Promise<void> {
  await act(async () => {
    fireEvent.pointerDown(trigger(), { button: 0, ctrlKey: false })
  })
}

async function typeOnTrigger(key: string): Promise<void> {
  await act(async () => {
    fireEvent.keyDown(trigger(), { key })
  })
}

async function search(query: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>('[cmdk-input]')!
  await act(async () => {
    fireEvent.change(input, { target: { value: query } })
  })
}

/** The warning under the field, a polite status region (the menu portals after it). */
const warning = (): string | null =>
  screen.getAllByRole('status', { hidden: true })[0]?.textContent ?? null

describe('BotAgentSettings agent picker', () => {
  it('opens on a saved agent that only installs first, as typing does, on a host that runs none', async () => {
    const setupOnly: NewTabAgentMenuRow[] = [
      { kind: 'chat', agent: 'kimi', setup: true },
      { kind: 'chat', agent: 'cursor', setup: true }
    ]
    hostHas(setupOnly, [], [])
    renderSettings('kimi')
    expect(warning()).toBe('Not installed')
    await openPicker()
    expect(railAgents()).toEqual(['Kimi'])
    expect(screen.queryByText('No agents detected')).toBeNull()
    cleanup()

    renderSettings('kimi')
    await typeOnTrigger('k')
    expect(railAgents()).toEqual(['Kimi'])
  })

  it('leaves the install offers to other pickers on a host that runs none', async () => {
    const model = settledModel([{ kind: 'chat', agent: 'kimi', setup: true }], [])
    const entries =
      model.state === 'settled'
        ? agentPickerEntriesFromRows(
            model.rows,
            [],
            () => ({ terminal: {}, structured: {} }),
            String,
            null
          )
        : []
    render(
      <TooltipProvider>
        <AgentLaunchPicker model={model} entries={entries} agent="kimi" onPick={vi.fn()} />
      </TooltipProvider>
    )
    await openPicker()
    expect(railAgents()).toEqual([])
    expect(screen.getByText('No agents detected')).toBeTruthy()
  })

  it('keeps a turned-off saved agent in the field, says why, and offers only agents that run', async () => {
    // Claude, the bot's agent, is off; Codex and Grok run; Kimi would only install first.
    hostHas(
      [
        { kind: 'cli', agent: 'codex', chat: true },
        { kind: 'chat', agent: 'grok' },
        { kind: 'chat', agent: 'kimi', setup: true }
      ],
      ['codex', 'grok'],
      ['claude']
    )
    renderSettings('claude')
    expect(trigger().getAttribute('aria-label')).toContain('Claude')
    expect(warning()).toBe('Off in Agent settings')
    await openPicker()
    expect(railAgents()).toEqual(['Codex', 'Grok'])
    await search('turbo')
    expect(options()).toEqual(['codex Turbo', 'grok Turbo'])
    await search('kimi')
    expect(options()).toEqual([])
    await search('claude')
    expect(options()).toEqual([])
  })

  it('offers nothing to edit for a turned-off saved agent when no agent runs here', async () => {
    hostHas([{ kind: 'chat', agent: 'kimi', setup: true }], [], ['codex'])
    renderSettings('codex')
    expect(trigger().getAttribute('aria-label')).toContain('Codex')
    expect(warning()).toBe('Off in Agent settings')
    await openPicker()
    expect(railAgents()).toEqual([])
    expect(options()).toEqual([])
  })

  it('says a saved agent with only a terminal here has no chat on this host', async () => {
    hostHas(
      [
        { kind: 'cli', agent: 'codex', chat: true },
        { kind: 'cli', agent: 'claude' }
      ],
      ['codex', 'claude'],
      []
    )
    renderSettings('claude')
    expect(warning()).toBe('No chat on this host')
    await openPicker()
    expect(railAgents()).toEqual(['Codex'])
  })

  it('clears the warning once the bot switches to an agent that runs here', async () => {
    hostHas([{ kind: 'chat', agent: 'codex' }], ['codex'], ['claude'])
    const update = vi.fn(async (): Promise<Bot | null> => makeTestBot({ agent: 'codex' }))
    const view = renderSettings('claude', update)
    expect(warning()).toBe('Off in Agent settings')
    await openPicker()
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: 'Codex' }))
    })
    expect(update).toHaveBeenCalledWith({ agent: 'codex', launch: null })
    view.rerender(
      <TooltipProvider>
        <BotAgentSettings bot={makeTestBot({ agent: 'codex' })} update={update} />
      </TooltipProvider>
    )
    expect(warning()).toBe('')
  })
})
