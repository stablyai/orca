import { QueryClient } from '@tanstack/react-query'
import { expect, it } from 'vitest'
import { TerminalQuickCommandsUpdate } from '../../../../src/shared/rpc-contract/terminal/terminal-quick-command-params'
import type { TerminalQuickCommand } from '../../../../src/shared/terminal/quick-commands/terminal-quick-command-types'
import { applyTerminalQuickCommandMutation } from '../../../../src/shared/terminal/quick-commands/terminal-quick-commands'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  QUICK_COMMANDS_INPUT,
  quickCommandProjectSetupsQuery,
  quickCommandsQueryKey,
  saveQuickCommandMutation
} from './quick-commands-host-query'

function upsert(id: string, command: string) {
  return {
    type: 'upsert' as const,
    command: {
      id,
      label: id,
      action: 'terminal-command' as const,
      command,
      appendEnter: true,
      scope: { type: 'global' as const }
    }
  }
}

// One desktop behind two routes (the workspace's local and server views); it holds the first save it gets.
function desktopHoldingFirstSave() {
  let stored: TerminalQuickCommand[] = []
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let saves = 0
  const route = (): RpcClient => ({
    ...createFakeRpcClient(),
    sendRequest: async (_method, params) => {
      const { mutation } = TerminalQuickCommandsUpdate.parse(params)
      saves += 1
      if (saves === 1) {
        await held
      }
      stored = applyTerminalQuickCommandMutation(stored, mutation)
      return {
        id: `rpc-${saves}`,
        ok: true,
        result: { terminalQuickCommands: stored },
        _meta: { runtimeId: 'runtime-1' }
      }
    }
  })
  return { local: route(), server: route(), release, stored: () => stored }
}

it('a save through a new workspace route waits for the saves queued on the route it replaced', async () => {
  const queryClient = new QueryClient()
  queryClient.setQueryData(quickCommandsQueryKey('host-1'), [])
  const desktop = desktopHoldingFirstSave()
  const save = (client: RpcClient, mutation: ReturnType<typeof upsert>) =>
    saveQuickCommandMutation(queryClient, { hostId: 'host-1', client }, mutation)

  const saved = Promise.all([
    save(desktop.local, upsert('qc-other', 'pnpm build')),
    save(desktop.local, upsert('qc-prompt', 'older edit')),
    save(desktop.server, upsert('qc-prompt', 'newer edit'))
  ])
  desktop.release()
  await saved

  const prompt = desktop.stored().find((command) => command.id === 'qc-prompt')
  expect(prompt && 'command' in prompt ? prompt.command : null).toBe('newer edit')
})

// Each route's save is held, then refused or stored as `outcomes` says, in send order.
function desktopSettlingSaves(outcomes: readonly boolean[]) {
  let stored: TerminalQuickCommand[] = []
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let saves = 0
  const route = (): RpcClient => ({
    ...createFakeRpcClient(),
    sendRequest: async (_method, params) => {
      const { mutation } = TerminalQuickCommandsUpdate.parse(params)
      const ok = outcomes[saves]
      saves += 1
      await held
      if (!ok) {
        return {
          id: `rpc-${saves}`,
          ok: false,
          error: { code: 'invalid_argument', message: 'Refused' },
          _meta: { runtimeId: 'runtime-1' }
        }
      }
      stored = applyTerminalQuickCommandMutation(stored, mutation)
      return {
        id: `rpc-${saves}`,
        ok: true,
        result: { terminalQuickCommands: stored },
        _meta: { runtimeId: 'runtime-1' }
      }
    }
  })
  return { local: route(), server: route(), release, stored: () => stored }
}

it.each([
  [true, true],
  [true, false],
  [false, true],
  [false, false]
])(
  'saves split across a route change settle on the desktop list (first ok: %s, second ok: %s)',
  async (...outcomes) => {
    const queryClient = new QueryClient()
    const key = quickCommandsQueryKey('host-1')
    queryClient.setQueryData(key, [])
    const desktop = desktopSettlingSaves(outcomes)
    const saved = Promise.all([
      saveQuickCommandMutation(
        queryClient,
        { hostId: 'host-1', client: desktop.local },
        upsert('qc-a', 'pnpm a')
      ),
      saveQuickCommandMutation(
        queryClient,
        { hostId: 'host-1', client: desktop.server },
        upsert('qc-b', 'pnpm b')
      )
    ])
    desktop.release()
    await saved

    expect(queryClient.getQueryData(key)).toEqual(desktop.stored())
  }
)

it('a refused setups read drops the project links an earlier answer gave', async () => {
  const refusing: RpcClient = {
    ...createFakeRpcClient(),
    sendRequest: async () => ({
      id: 'rpc-setups',
      ok: false,
      error: { code: 'method_not_found', message: 'Unknown method' },
      _meta: { runtimeId: 'runtime-1' }
    })
  }
  const linked = [
    { hostId: 'local', projectId: 'proj-1', repoId: 'checkout-1' },
    { hostId: 'local', projectId: 'proj-1', repoId: 'checkout-2' }
  ]

  const setups = await quickCommandProjectSetupsQuery.fetch(
    refusing,
    { exec: 'local' },
    QUICK_COMMANDS_INPUT,
    linked,
    { live: false, previousFromStore: false, hostId: 'host-1' }
  )

  expect(setups).toEqual([])
})
