import { createElement, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { TerminalQuickCommandsUpdate } from '../../../../src/shared/rpc-contract/terminal/terminal-quick-command-params'
import { applyTerminalQuickCommandMutation } from '../../../../src/shared/terminal/quick-commands/terminal-quick-commands'
import type { TerminalQuickCommand } from '../../../../src/shared/terminal/quick-commands/terminal-quick-command-types'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { QuickCommandsSheet } from './QuickCommandsSheet'

vi.mock('react-native', () => ({ Alert: { alert: vi.fn() } }))
vi.mock('../../components/bottom-drawer/BottomDrawer', () => ({
  BottomDrawer: ({ children }: { children: ReactNode }) =>
    createElement('BottomDrawer', null, children)
}))
vi.mock('../../components/nav-bar/SheetHeader', () => ({
  SheetHeader: (props: Record<string, unknown>) => createElement('SheetHeader', props)
}))
vi.mock('./QuickCommandsList', () => ({
  QuickCommandsList: (props: Record<string, unknown>) => createElement('List', props),
  QuickCommandAgentPicker: () => null
}))
vi.mock('./QuickCommandEditorForm', () => ({
  QuickCommandEditorForm: (props: Record<string, unknown>) => createElement('Editor', props)
}))

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

// Applies writes like the host's upsert by id; the first reply is lost after the host saved it.
function hostWithLostFirstReply() {
  let saved: TerminalQuickCommand[] = []
  let loseReply = true
  const client: RpcClient = {
    ...createFakeRpcClient(),
    sendRequest: async (method: string, params?: unknown): Promise<RpcResponse> => {
      if (method === 'settings.updateTerminalQuickCommands') {
        const { mutation } = TerminalQuickCommandsUpdate.parse(params)
        saved = applyTerminalQuickCommandMutation(saved, mutation)
        if (loseReply) {
          loseReply = false
          throw new Error('timed out')
        }
      }
      return {
        id: 'rpc-1',
        ok: true,
        result: { terminalQuickCommands: saved },
        _meta: { runtimeId: 'runtime-1' }
      }
    }
  }
  return { client, saved: () => saved }
}

function props(renderer: ReactTestRenderer, name: string) {
  return renderer.root.find((node) => String(node.type) === name).props
}

async function openNewCommandAfterFailedSave(client: RpcClient) {
  await act(async () => {
    tree = create(
      createElement(
        QueryClientProvider,
        { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
        createElement(QuickCommandsSheet, {
          visible: true,
          onClose: () => {},
          client,
          hostId: 'host-1',
          repoId: null,
          repoName: null,
          agentPromptMaxLength: null,
          onLaunch: () => false
        })
      )
    )
  })
  const renderer = tree!
  // Without the loaded list, Save has nothing to roll back to and sends nothing.
  for (let wait = 0; props(renderer, 'List').disabled && wait < 20; wait++) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
  }
  expect(props(renderer, 'List').disabled).toBe(false)
  act(() => props(renderer, 'List').onAdd())
  act(() => props(renderer, 'Editor').onChange({ label: 'Build', command: 'npm run build' }))
  await act(async () => props(renderer, 'SheetHeader').trailing.onPress())
  return renderer
}

it('retrying Save after a lost reply updates the saved command instead of adding a copy', async () => {
  const host = hostWithLostFirstReply()
  const renderer = await openNewCommandAfterFailedSave(host.client)
  expect(props(renderer, 'Editor').error).toBe('timed out')
  // The retry reuses the sent id, but the header stays Add until a save succeeds.
  expect(props(renderer, 'SheetHeader').title).toBe('Add Quick Command')
  expect(props(renderer, 'SheetHeader').trailing.label).toBe('Add')
  await act(async () => props(renderer, 'SheetHeader').trailing.onPress())

  expect(host.saved().map((command) => command.label)).toEqual(['Build'])
})
