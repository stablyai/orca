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
let queryClient = createTestQueryClient()
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
  queryClient = createTestQueryClient()
})

function createTestQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

function sheetElement(sheetProps: {
  client: RpcClient
  repoId: string | null
  executionHostId?: string
  visible?: boolean
}) {
  return createElement(
    QueryClientProvider,
    { client: queryClient },
    createElement(QuickCommandsSheet, {
      visible: sheetProps.visible ?? true,
      onClose: () => {},
      client: sheetProps.client,
      hostId: 'host-1',
      repoId: sheetProps.repoId,
      repoName: sheetProps.repoId,
      executionHostId: sheetProps.executionHostId ?? null,
      agentPromptMaxLength: null,
      onLaunch: () => false
    })
  )
}

// Without the loaded list, Save has nothing to roll back to and sends nothing.
async function waitForList(): Promise<void> {
  for (let wait = 0; props(tree!, 'List').disabled && wait < 20; wait++) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
  }
}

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
    tree = create(sheetElement({ client, repoId: null }))
  })
  const renderer = tree!
  await waitForList()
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

function createProjectScopeHost(options: {
  commands: TerminalQuickCommand[]
  setupsResponse: () => Promise<RpcResponse>
}): RpcClient {
  return {
    ...createFakeRpcClient(),
    sendRequest: async (method: string): Promise<RpcResponse> => {
      if (method === 'projectHostSetup.list') {
        return await options.setupsResponse()
      }
      return {
        id: 'rpc-qc',
        ok: true,
        result: { terminalQuickCommands: options.commands },
        _meta: { runtimeId: 'runtime-1' }
      }
    }
  }
}

function repoQuickCommand(id: string, repoId: string): TerminalQuickCommand {
  return {
    id,
    label: id,
    action: 'terminal-command',
    command: 'pnpm test',
    appendEnter: true,
    scope: { type: 'repo', repoId }
  }
}

async function renderSheet(sheetProps: Parameters<typeof sheetElement>[0]) {
  const element = sheetElement(sheetProps)
  await act(async () => {
    if (tree) {
      tree.update(element)
    } else {
      tree = create(element)
    }
  })
  await waitForList()
  return props(tree!, 'List')
}

function repoCommandIds(listProps: ReturnType<typeof props>): string[] {
  return listProps.repoCommands.map((command: TerminalQuickCommand) => command.id)
}

it('shows a repo-scoped command from another checkout of the same project', async () => {
  const client = createProjectScopeHost({
    commands: [repoQuickCommand('qc-1', 'checkout-1')],
    setupsResponse: async () => ({
      id: 'rpc-setups',
      ok: true,
      result: {
        setups: [
          { hostId: 'local', projectId: 'proj-1', repoId: 'checkout-1' },
          { hostId: 'local', projectId: 'proj-1', repoId: 'checkout-2' }
        ]
      },
      _meta: { runtimeId: 'runtime-1' }
    })
  })

  const list = await renderSheet({ client, repoId: 'checkout-2' })
  expect(repoCommandIds(list)).toEqual(['qc-1'])
  expect(list.error).toBeNull()
})

it('matches an SSH workspace against a project command using executionHostId', async () => {
  const client = createProjectScopeHost({
    commands: [repoQuickCommand('qc-local', 'local-checkout')],
    setupsResponse: async () => ({
      id: 'rpc-setups',
      ok: true,
      result: {
        setups: [
          { hostId: 'local', projectId: 'proj-1', repoId: 'local-checkout' },
          { hostId: 'ssh:box', projectId: 'proj-1', repoId: 'ssh-checkout' }
        ]
      },
      _meta: { runtimeId: 'runtime-1' }
    })
  })

  const list = await renderSheet({ client, repoId: 'ssh-checkout', executionHostId: 'ssh:box' })
  expect(repoCommandIds(list)).toEqual(['qc-local'])
})

it('falls back to exact repoId matching without an error banner when projectHostSetup.list fails', async () => {
  const client = createProjectScopeHost({
    commands: [
      repoQuickCommand('qc-exact', 'checkout-2'),
      repoQuickCommand('qc-other-checkout', 'checkout-1')
    ],
    setupsResponse: async () => ({
      id: 'rpc-setups',
      ok: false,
      error: { code: 'method_not_found', message: 'Unknown method' },
      _meta: { runtimeId: 'runtime-1' }
    })
  })

  const list = await renderSheet({ client, repoId: 'checkout-2' })
  expect(repoCommandIds(list)).toEqual(['qc-exact'])
  expect(list.error).toBeNull()
})

it('reopening after a failed setups read stays loading until the retry settles', async () => {
  let setupsReads = 0
  let answerSetups: (response: RpcResponse) => void = () => {}
  const client = createProjectScopeHost({
    commands: [repoQuickCommand('qc-1', 'checkout-1')],
    setupsResponse: () => {
      setupsReads += 1
      return setupsReads === 1
        ? Promise.reject(new Error('offline'))
        : new Promise((resolve) => (answerSetups = resolve))
    }
  })

  expect(repoCommandIds(await renderSheet({ client, repoId: 'checkout-2' }))).toEqual([])
  await renderSheet({ client, repoId: 'checkout-2', visible: false })
  const reopened = await renderSheet({ client, repoId: 'checkout-2' })
  expect(reopened.loading).toBe(true)

  await act(async () =>
    answerSetups({
      id: 'rpc-setups',
      ok: true,
      result: {
        setups: [
          { hostId: 'local', projectId: 'proj-1', repoId: 'checkout-1' },
          { hostId: 'local', projectId: 'proj-1', repoId: 'checkout-2' }
        ]
      },
      _meta: { runtimeId: 'runtime-1' }
    })
  )
  await waitForList()
  const settled = props(tree!, 'List')
  expect(settled.loading).toBe(false)
  expect(repoCommandIds(settled)).toEqual(['qc-1'])
})
