// @vitest-environment happy-dom
// Guards #93519: stale-cache save bursts fanning out N status.get probes instead of 1 shared
// probe, non-opt-in callers probing on pin mismatch, and relayed explicit refusal double-probing.
import { afterEach, expect, it, vi } from 'vitest'
import { createCompatibleRuntimeStatusResponse as compat } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import * as cc from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { callRuntimeRpc, type RuntimeRpcCallOptions } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeConnectionChangedBeforeSendError as ChangedErr } from '@/runtime/rpc/calls/runtime-rpc-result'
const [ENV, RELAY] = ['wsl:Ubuntu', 'relayed-wsl:win:wsl%3AUbuntu']
const [CHG, ID_ERR] = ['runtime_environment_changed', 'Runtime environment identity changed']
type R = { method: string; expectedEnvironmentRuntimeId?: string }
const okW = () => ({ id: '1', ok: true, result: { ok: true }, _meta: { runtimeId: 'rt-b' } })
const moved = () => ({ id: 'e', ok: false, error: { code: CHG, message: ID_ERR } })
const rpc = (o: RuntimeRpcCallOptions, id = ENV) =>
  callRuntimeRpc({ kind: 'environment', environmentId: id }, 'files.write', {}, o)
const optB = { expectedEnvironmentRuntimeId: 'rt-b', refreshStaleCompatibilityOnPinMismatch: true }
const run4 = <T>(fn: () => Promise<T>) => Promise.all(Array.from({ length: 4 }, fn))
function arm(onWrite: (r: R) => unknown, id = ENV) {
  let probes = (cc.clearRuntimeCompatibilityCache(), 0)
  cc.markRuntimeEnvironmentCompatible(id, compat('rt-a').result)
  const st = async () => (++probes, await Promise.resolve(), compat('rt-b'))
  const call = vi.fn(async (r: R) => (r.method === 'status.get' ? st() : onWrite(r)))
  return (vi.stubGlobal('api', { runtimeEnvironments: { call } }), () => probes)
}
afterEach(() => (cc.clearRuntimeCompatibilityCache(), vi.unstubAllGlobals()))
it('coalesces stale-cache bursts to 1 probe and bounds non-opt-in & relayed refreshes', async () => {
  const ok4 = Array.from({ length: 4 }, () => ({ ok: true }))
  const expP = arm(okW)
  expect([await run4(() => rpc(optB)), expP()]).toEqual([ok4, 1])
  const infP = arm((r) => (r.expectedEnvironmentRuntimeId === 'rt-a' ? moved() : okW()))
  expect([await run4(() => rpc({ pinCompatibilityRuntimeId: true })), infP()]).toEqual([ok4, 1])
  const noOptP = arm(okW)
  await expect(rpc({ expectedEnvironmentRuntimeId: 'rt-b' })).rejects.toBeInstanceOf(ChangedErr)
  const relP = arm(moved, RELAY)
  await expect(rpc(optB, RELAY)).rejects.toThrow(ID_ERR)
  expect([noOptP(), relP()]).toEqual([0, 1])
})
