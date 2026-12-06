import { expect, it } from 'vitest'
import { RuntimeRpcEnvelopeSchema } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { RuntimeRpcCallQueuePool } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-call-queue'
import { KnownRuntimeEnvironmentSchema } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environment-schemas'
import { runtimeEnvironmentRevisionFailure } from '../../../../../../main/ipc/runtime-environments/requests/runtime-environment-revision-guard'
import { RuntimeConnectionChangedBeforeSendError } from '../../../../runtime/rpc/calls/runtime-rpc-result'
import {
  createWorktreeRegistrationRemovalProof,
  registrationRemovalRpcOwner
} from './worktree-registration-removal-proof'

const TARGET = { kind: 'environment', environmentId: 'server' } as const
const WORKTREE_ID = 'repo::/checkout'

it('retains the scan envelope owner across a queued runtime replacement', async () => {
  const decoded = RuntimeRpcEnvelopeSchema.parse(
    JSON.parse(
      JSON.stringify({ id: 'scan', ok: true, result: {}, _meta: { runtimeId: 'runtime-a' } })
    )
  )
  if (!('ok' in decoded) || !decoded.ok) {
    throw new Error('Expected a successful scan envelope')
  }
  const proof = createWorktreeRegistrationRemovalProof(
    TARGET,
    decoded._meta.runtimeId,
    [WORKTREE_ID],
    1
  )
  let current = KnownRuntimeEnvironmentSchema.parse({
    id: 'server',
    name: 'Server',
    createdAt: 1,
    updatedAt: 1,
    pairingRevision: 1,
    lastUsedAt: null,
    runtimeId: 'runtime-a',
    endpoints: [
      {
        id: 'ws',
        kind: 'websocket',
        label: 'Local fixture',
        endpoint: 'ws://127.0.0.1:1',
        deviceToken: 'fixture',
        publicKeyB64: 'fixture'
      }
    ],
    preferredEndpointId: 'ws'
  })
  const queue = new RuntimeRpcCallQueuePool(1)
  let release: (() => void) | undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const blocker = queue.enqueue('server', 'worktree.rm', () => gate)
  let destructiveEffects = 0
  const removal = queue.enqueue('server', 'worktree.rm', async () => {
    const owner = registrationRemovalRpcOwner(proof, TARGET, WORKTREE_ID)
    const refusal = runtimeEnvironmentRevisionFailure(
      current,
      owner.expectedEnvironmentPairingRevision,
      'worktree.rm',
      owner.expectedEnvironmentRuntimeId
    )
    if (refusal) {
      return refusal
    }
    destructiveEffects += 1
    return null
  })
  current = { ...current, runtimeId: 'runtime-b' }
  release?.()
  await blocker
  expect(await removal).toMatchObject({
    ok: false,
    error: { code: 'runtime_environment_changed' }
  })
  expect(destructiveEffects).toBe(0)
})

it('refuses absent, cross-host and cross-workspace registration proofs', () => {
  const proof = createWorktreeRegistrationRemovalProof(TARGET, 'runtime-a', [WORKTREE_ID], 1)
  expect(() => registrationRemovalRpcOwner(undefined, TARGET, WORKTREE_ID)).toThrow(
    RuntimeConnectionChangedBeforeSendError
  )
  expect(() =>
    registrationRemovalRpcOwner(proof, { kind: 'environment', environmentId: 'other' }, WORKTREE_ID)
  ).toThrow(RuntimeConnectionChangedBeforeSendError)
  expect(() => registrationRemovalRpcOwner(proof, TARGET, 'repo::/restored')).toThrow(
    RuntimeConnectionChangedBeforeSendError
  )
})
