// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as BotCatalog from '@/lib/bot-catalog'
import type * as RuntimeRpc from '@/runtime/rpc/calls/runtime-rpc-call'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import type { BotImportSource } from '../../../../shared/bots/bot-import'
import type { BotCreateHostChoice } from './bot-create-hosts'
import { ImportBotDialog } from './ImportBotDialog'

const mocks = vi.hoisted(() => ({
  localSources: vi.fn<() => Promise<{ sources: BotImportSource[] }>>(),
  serverSources: vi.fn<() => Promise<{ sources: BotImportSource[] }>>(),
  choices: new Array<string>(),
  bots: new Array<Bot>(),
  createBot: vi.fn<(...args: unknown[]) => Promise<never>>(),
  openBotHomeTab: vi.fn(async (_bot: Bot, _options: unknown) => {})
}))

vi.mock('@/lib/bot-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof BotCatalog>()),
  createBot: mocks.createBot,
  openBotHomeTab: mocks.openBotHomeTab,
  readHostBots: () => mocks.bots
}))
vi.mock('@/lib/keyboard/shortcut-platform', () => ({ getShortcutPlatform: () => 'darwin' }))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpc>()),
  callRuntimeRpc: (target: { kind: string }, method: string) => {
    if (method === 'bots.import.sources') {
      return target.kind === 'local' ? mocks.localSources() : mocks.serverSources()
    }
    return Promise.resolve({ state: 'signed-out' })
  }
}))
vi.mock('./use-bot-agent-choices', () => ({
  useBotAgentMenu: () => ({ model: { state: 'loading' }, choices: mocks.choices })
}))
vi.mock('./BotRunsOnPicker', () => ({
  BotRunsOnPicker: ({ hostChoice }: { hostChoice: BotCreateHostChoice }) => (
    <div data-selected-host={hostChoice.host.hostId}>
      {hostChoice.hosts.map((host) => (
        <button key={host.hostId} type="button" onClick={() => hostChoice.setHostId(host.hostId)}>
          {host.label}
        </button>
      ))}
    </div>
  )
}))

const environment = {
  id: 'north-station',
  name: 'North station',
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: null,
  endpoints: [],
  preferredEndpointId: 'north-station'
}

function sources(names: string[]): { sources: BotImportSource[] } {
  return {
    sources: [
      {
        app: 'openclaw',
        home: '/sandbox/agents',
        bots: names.map((name) => ({
          name,
          agent: name.toLowerCase(),
          path: `/sandbox/agents/${name}`,
          absolutePath: `/sandbox/agents/${name}`
        }))
      }
    ]
  }
}

const initial = useAppStore.getState()

beforeEach(() => {
  mocks.choices.splice(0, Infinity, 'claude')
  mocks.bots.length = 0
  // Never settles: these assert what was asked for.
  mocks.createBot.mockReset().mockReturnValue(new Promise<never>(() => {}))
  mocks.openBotHomeTab.mockClear()
  mocks.localSources.mockReset().mockResolvedValue(sources(['Harbor', 'Scout']))
  mocks.serverSources.mockReset().mockResolvedValue(sources(['Aster']))
  useAppStore.setState({
    runtimeEnvironments: [environment],
    runtimeStatusByEnvironmentId: new Map([
      [
        environment.id,
        {
          status: createCompatibleRuntimeStatusResponse(environment.id).result,
          checkedAt: 1
        }
      ]
    ])
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState({
    runtimeEnvironments: initial.runtimeEnvironments,
    runtimeStatusByEnvironmentId: initial.runtimeStatusByEnvironmentId
  })
})

const nameInput = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Name' })

function renderImport() {
  const onOpenChange = vi.fn()
  const dialog = (open: boolean) => (
    <TooltipProvider>
      <ImportBotDialog open={open} onOpenChange={onOpenChange} />
    </TooltipProvider>
  )
  const { rerender } = render(dialog(true))
  return { setOpen: (open: boolean) => rerender(dialog(open)), onOpenChange }
}

describe('ImportBotDialog lifecycle reset', () => {
  it.each(['cancel', 'controlled-close'] as const)(
    'resets typed name, host selection, and export mode across reopen after %s',
    async (mode) => {
      const { setOpen, onOpenChange } = renderImport()
      await waitFor(() => expect(nameInput().value).toBe('Harbor'))

      fireEvent.click(screen.getByRole('button', { name: 'North station' }))
      await waitFor(() => expect(nameInput().value).toBe('Aster'))
      fireEvent.click(screen.getByRole('button', { name: 'From export' }))
      // The toggle waits on the unsaved-draft check, so it lands a tick later.
      expect(await screen.findByRole('button', { name: 'Back' })).toBeTruthy()
      fireEvent.change(nameInput(), { target: { value: 'Custom draft' } })
      expect(nameInput().value).toBe('Custom draft')

      if (mode === 'cancel') {
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
        expect(onOpenChange).toHaveBeenCalledWith(false)
        setOpen(false)
      } else {
        setOpen(false)
        expect(onOpenChange).not.toHaveBeenCalled()
      }

      setOpen(true)
      await waitFor(() => expect(nameInput().value).toBe('Harbor'))
      expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
      expect(screen.getByRole('button', { name: 'From export' })).toBeTruthy()
      expect(
        document.querySelector('[data-selected-host]')?.getAttribute('data-selected-host')
      ).toBe('local')
    }
  )
})

describe('ImportBotDialog search shortcut', () => {
  const names = ['Scout', 'Aster', 'Birch', 'Cedar', 'Dune', 'Ember', 'Harbor']
  const searchFor = async (value: string): Promise<HTMLElement> => {
    const search = await screen.findByRole('combobox', { name: 'Search bots' })
    fireEvent.change(search, { target: { value } })
    return search
  }
  const chord = (target: HTMLElement, repeat = false) =>
    fireEvent.keyDown(target, { key: 'Enter', metaKey: true, repeat })

  it('creates the highlighted row once, never the hidden pick or its typed name', async () => {
    mocks.localSources.mockResolvedValue(sources(names))
    renderImport()
    const search = await searchFor('nothing matches')
    fireEvent.change(nameInput(), { target: { value: 'Scout draft' } })
    chord(search)
    expect(mocks.createBot).not.toHaveBeenCalled()
    await searchFor('harbor')
    chord(search)
    chord(search)
    chord(search, true)
    expect(mocks.createBot).toHaveBeenCalledOnce()
    expect(mocks.createBot).toHaveBeenCalledWith(
      'local',
      expect.objectContaining({
        name: 'Harbor',
        importFrom: {
          app: 'openclaw',
          agent: 'harbor',
          path: '/sandbox/agents/Harbor',
          name: 'Harbor'
        }
      })
    )
    expect(nameInput().value).toBe('Harbor')
  })

  it('leaves the pick alone when its row cannot act, and updates without an agent to create with', async () => {
    mocks.choices.length = 0
    const found = sources(names)
    const harbor = found.sources[0]!.bots[6]!
    harbor.importedAs = { botId: 'earlier', name: 'Old Harbor' }
    mocks.localSources.mockResolvedValue(found)
    const earlier: Bot = {
      id: 'earlier',
      name: 'Old Harbor',
      hostId: 'local',
      folder: 'old-harbor',
      folderWorkspaceId: 'fw-earlier',
      agent: 'claude',
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [],
      slack: null,
      linear: null,
      github: null,
      chatSessionId: null,
      createdAt: 1,
      updatedAt: 1
    }
    mocks.bots.push(earlier)
    renderImport()
    const search = await searchFor('aster')
    chord(search)
    expect(nameInput().value).toBe('Scout')
    expect(mocks.createBot).not.toHaveBeenCalled()
    await searchFor('harbor')
    chord(search)
    expect(mocks.openBotHomeTab).toHaveBeenCalledExactlyOnceWith(earlier, {
      draft: 'Bring over anything new from Harbor in OpenClaw.'
    })
    expect(mocks.createBot).not.toHaveBeenCalled()
  })

  it('drops a late list from the computer left behind and returns focus to the name', async () => {
    mocks.localSources.mockResolvedValue(sources(names))
    let answer = (_value: { sources: BotImportSource[] }): void => {}
    mocks.serverSources.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    renderImport()
    const search = await searchFor('harbor')
    search.focus()
    fireEvent.click(screen.getByRole('button', { name: 'North station' }))
    expect(screen.queryByRole('combobox', { name: 'Search bots' })).toBeNull()
    expect(document.activeElement).toBe(nameInput())
    fireEvent.click(screen.getAllByRole('button', { name: /this|local/i })[0]!)
    await searchFor('')
    answer(sources(['Stale']))
    await Promise.resolve()
    expect(screen.queryByText('Stale')).toBeNull()
    expect(nameInput().value).toBe('Scout')
  })
})
