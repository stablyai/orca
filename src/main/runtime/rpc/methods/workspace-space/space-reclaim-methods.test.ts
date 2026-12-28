import { describe, expect, it } from 'vitest'
import { SPACE_RECLAIM_METHODS } from './space-reclaim-methods'
import type { RpcContext } from '../../core'

const apply = SPACE_RECLAIM_METHODS.find((method) => method.name === 'workspaceSpace.reclaimApply')!

function ctx(caller: RpcContext['caller'], clientKind?: RpcContext['clientKind']): RpcContext {
  const partial: Partial<RpcContext> = {
    caller,
    clientKind,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reclaimApply only reads getExistingOrchestrationDb from the runtime
    runtime: {
      parts: { orchestration: { getExistingOrchestrationDb: () => null } }
    } as unknown as RpcContext['runtime']
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only caller, clientKind and runtime
  return partial as RpcContext
}

describe('workspaceSpace.reclaimApply', () => {
  it('refuses agents, the CLI and other Orcas before deleting anything', async () => {
    const callers: RpcContext['caller'][] = [
      { kind: 'local-cli' },
      { kind: 'paired-device', deviceId: 'device-1', agent: true },
      { kind: 'paired-device', deviceId: 'device-2' }
    ]
    for (const caller of callers) {
      await expect(
        apply.handler({ scanId: 'scan-1', candidateId: 'folder:/x' }, ctx(caller))
      ).rejects.toThrow(/done by a person/)
    }
  })

  it('lets a person in the app ask, and refuses ids no recent scan offered', async () => {
    await expect(
      apply.handler({ scanId: 'scan-1', candidateId: 'folder:/etc' }, ctx({ kind: 'desktop' }))
    ).resolves.toMatchObject({ ok: false, reason: 'not-found' })
  })
})
