import { describe, expect, it } from 'vitest'
import { peerRunFenceRefusal } from './peer-run-access'

const peer = {
  kind: 'peer',
  address: 'peer:peerconv_mac',
  peerRun: { run_id: 'run_peer', home_label: 'Mac' }
} as const

describe('a paired Orca refused a subject outside the Run it coordinates', () => {
  it('names the owning Run but no coordinator identity', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the peer Run is read.
    const text = peerRunFenceRefusal('ctx_terra', 'run_owner', peer as never)
    expect(text).toBe(
      "ctx_terra belongs to Run run_owner, not Mac's Run (run_peer). Only that Run's coordinator can change it. No effects were applied."
    )
    expect(text).not.toMatch(/orca_session_id|term_|coordinator:/)
  })

  it('says when the subject is in no Run here', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    const text = peerRunFenceRefusal('orca_session_id:x', undefined, peer as never)
    expect(text).toBe(
      "orca_session_id:x is in no Run here, not Mac's Run (run_peer). No effects were applied."
    )
  })
})

it('refuses a write outside its Run with no effects, naming no coordinator', async () => {
  const { checkPeerAccess } = await import('./peer-run-access')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fence reads only the Dispatch's Run.
  const db = {
    getDispatchContextById: () => ({ run_id: 'run_owner' }),
    getRun: () => ({ coordinator_orca_session_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' })
  } as never
  let refusal: unknown
  try {
    checkPeerAccess(
      { kind: 'writes', targets: { dispatch: 'dispatch' } },
      { dispatch: 'ctx_terra' },
      db,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
      peer as never
    )
  } catch (error) {
    refusal = error
  }
  expect(refusal).toMatchObject({ code: 'forbidden', data: { effectsApplied: false } })
  expect(refusal).toBeInstanceOf(Error)
  expect(refusal instanceof Error ? refusal.message : '').not.toContain('aaaaaaaa')
})
