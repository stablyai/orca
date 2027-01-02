// Host changes an agent's CLI or a plugin could otherwise make with the pairing or socket it holds.
import { expect, it } from 'vitest'
import type { RpcContext } from '../core'
import { ACCOUNT_METHODS } from './accounts/accounts'
import { ACP_REGISTRY_METHODS } from './acp-registry/acp-registry-methods'
import { BOT_GROUP_METHODS } from './bots/groups/bot-groups'
import { WORKTREE_METHODS } from './workspaces/worktree'

const METHODS = [
  ...ACCOUNT_METHODS,
  ...ACP_REGISTRY_METHODS,
  ...BOT_GROUP_METHODS,
  ...WORKTREE_METHODS
]
const PAST_THE_GATE = 'the runtime was read'

async function call(name: string, params: object, from: Partial<RpcContext>): Promise<unknown> {
  const runtime = new Proxy(
    {},
    {
      get: () => {
        throw new Error(PAST_THE_GATE)
      }
    }
  )
  const method = METHODS.find((one) => one.name === name)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: none of the methods named here streams.
  const handler = method!.handler as (params: unknown, context: RpcContext) => unknown
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each gate reads only who called, before any runtime.
  return await handler(params, { runtime, ...from } as unknown as RpcContext)
}

const localCli: Partial<RpcContext> = { caller: { kind: 'local-cli' } }
const pairedCli: Partial<RpcContext> = {
  caller: { kind: 'paired-device', deviceId: 'd', agent: true },
  callerScope: { kind: 'runtime-paired', grants: [] },
  clientKind: 'runtime',
  pairedDeviceId: 'd'
}
const plugin: Partial<RpcContext> = {
  caller: { kind: 'desktop' },
  plugin: { key: 'p', name: 'P' }
}
const desktop: Partial<RpcContext> = { caller: { kind: 'desktop' } }
/** A phone, Orca Web, or a desktop from before it said a person uses it. */
const pairedWindow: Partial<RpcContext> = {
  caller: { kind: 'paired-device', deviceId: 'd' },
  callerScope: { kind: 'runtime-paired', grants: [], browser: true },
  clientKind: 'runtime',
  clientCapabilities: [],
  pairedDeviceId: 'd'
}

it('runs a created worktree’s setup only once a person approved it', async () => {
  const params = { worktree: 'id:w1', approvedSetupHash: 'a'.repeat(64) }
  for (const from of [localCli, pairedCli, plugin]) {
    await expect(call('worktree.runApprovedSetup', params, from)).rejects.toThrow('Only a person')
  }
  for (const from of [desktop, pairedWindow]) {
    await expect(call('worktree.runApprovedSetup', params, from)).rejects.toThrow(PAST_THE_GATE)
  }
})

it('takes account environment only from the desktop that owns the host', async () => {
  for (const from of [localCli, pairedCli, plugin]) {
    await expect(call('accounts.setHostLaunchEnv', {}, from)).rejects.toThrow('Only the Orca')
  }
  // A WSL host hears its selected accounts from the desktop over a pairing.
  await expect(call('accounts.setHostLaunchEnv', {}, pairedWindow)).rejects.toThrow(PAST_THE_GATE)
})

it('installs, runs and removes custom ACP agents only for a person at a desktop app', async () => {
  for (const from of [localCli, pairedCli, plugin, pairedWindow]) {
    for (const [name, params] of [
      ['acpRegistry.install', { registryId: 'x', distribution: 'npx' }],
      ['acpRegistry.probe', { command: '/nonexistent/acp-agent', args: [] }],
      ['acpRegistry.removeRuntime', { registryId: 'x' }]
    ] as const) {
      await expect(call(name, params, from)).rejects.toThrow('from the Orca desktop app')
    }
  }
})

it('lets no agent over a pairing run the owner’s group rooms', async () => {
  const params = { groupIds: [] }
  await expect(call('bots.groups.reorder', params, pairedCli)).rejects.toThrow('human owner')
  await expect(call('bots.groups.reorder', params, pairedWindow)).rejects.toThrow(PAST_THE_GATE)
})
