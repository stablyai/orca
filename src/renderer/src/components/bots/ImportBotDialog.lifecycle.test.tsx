// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as RuntimeRpc from '@/runtime/rpc/calls/runtime-rpc-call'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store'
import type { BotImportSource } from '../../../../shared/bots/bot-import'
import type { BotCreateHostChoice } from './bot-create-hosts'
import { ImportBotDialog } from './ImportBotDialog'

const mocks = vi.hoisted(() => ({
  localSources: vi.fn<() => Promise<{ sources: BotImportSource[] }>>(),
  serverSources: vi.fn<() => Promise<{ sources: BotImportSource[] }>>()
}))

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
  useBotAgentMenu: () => ({ model: { state: 'loading' }, choices: ['claude'] })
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
      fireEvent.change(nameInput(), { target: { value: 'Custom draft' } })
      expect(nameInput().value).toBe('Custom draft')
      expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy()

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
