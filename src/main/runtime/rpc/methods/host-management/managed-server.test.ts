import { afterEach, describe, expect, it } from 'vitest'
import type { RpcContext } from '../../core'
import type { RpcCallerScope } from '../../callers/rpc-caller-scope'
import {
  registerManagedServerActions,
  type ManagedServerActions
} from '../../../hosts/management/managed-server-actions-registry'
import { MANAGED_SERVER_METHODS } from './managed-server'

const update = MANAGED_SERVER_METHODS.find((method) => method.name === 'managedServer.update')!

function updateAs(callerScope: RpcCallerScope | undefined, params: Record<string, unknown>) {
  const calls: unknown[][] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the update handler calls only update.
  registerManagedServerActions({
    update: async (...args: unknown[]) => {
      calls.push(args)
      return { outcome: 'updated' }
    }
  } as unknown as ManagedServerActions)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only callerScope.
  const context = { callerScope } as RpcContext
  const parsed = update.params.parse({ selector: 'server-1', ...params })
  // The dispatcher awaits the handler, so a throw reaches the phone as a rejection.
  return { result: async () => update.handler(parsed, context), calls }
}

afterEach(() => registerManagedServerActions(null))

describe('managedServer.update caller scope', () => {
  it('keeps a phone to Update anyway: forcing or ending in-process terminals is refused', async () => {
    for (const params of [{ endInProcessTerminals: true }, { force: true }]) {
      const phone = updateAs({ kind: 'mobile' }, params)
      await expect(phone.result()).rejects.toThrow('managed_server_update_option_not_allowed')
      expect(phone.calls).toEqual([])
    }
    const anyway = updateAs(
      { kind: 'mobile' },
      { pastLiveTerminals: { incumbentVersion: '0.1.0+a', uncounted: true } }
    )
    await anyway.result()
    expect(anyway.calls).toEqual([
      ['server-1', false, { incumbentVersion: '0.1.0+a', uncounted: true }, false]
    ])
  })

  it('leaves the desktop and CLI their force and end-terminals options', async () => {
    for (const scope of [undefined, { kind: 'runtime-paired', grants: [] } as const]) {
      const desktop = updateAs(scope, { force: true, endInProcessTerminals: true })
      await desktop.result()
      expect(desktop.calls).toEqual([['server-1', true, undefined, true]])
    }
  })
})
