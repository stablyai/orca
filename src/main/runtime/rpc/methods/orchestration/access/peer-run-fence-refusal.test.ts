import { describe, expect, it } from 'vitest'
import { peerRunFenceRefusal } from './peer-run-access'

const peer = {
  kind: 'peer',
  address: 'peer:peerconv_mac',
  peerRun: { run_id: 'run_peer', home_label: 'Mac' }
} as const

function db(runs: Record<string, object>, peerRuns: Record<string, object> = {}) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refusal reads only these two lookups.
  return {
    getRun: (id: string) => runs[id],
    getPeerRun: (id: string) => peerRuns[id]
  } as never
}

describe('a paired Orca refused a subject outside the Run it coordinates', () => {
  it('names the Run that owns the subject and its coordinator', () => {
    const text = peerRunFenceRefusal(
      db({ run_owner: { coordinator_handle: 'term_coord' } }),
      'ctx_terra',
      'run_owner',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the peer Run is read.
      peer as never
    )
    expect(text).toBe(
      "ctx_terra is in Run run_owner here, coordinated by term_coord, not in the Run Mac coordinates here (run_peer). Only that Run's coordinator can change it. No effects were applied."
    )
  })

  it('names another paired Orca that coordinates the owning Run', () => {
    const text = peerRunFenceRefusal(
      db({}, { run_other: { home_label: 'Laptop' } }),
      'ctx_terra',
      'run_other',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
      peer as never
    )
    expect(text).toContain('coordinated by another paired Orca, Laptop')
    expect(text).toContain('No effects were applied.')
  })

  it('says when the subject is in no Run here', () => {
    const text = peerRunFenceRefusal(
      db({}),
      'orca_session_id:x',
      undefined,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
      peer as never
    )
    expect(text).toBe(
      'orca_session_id:x is in no Run here, so it is not in the Run Mac coordinates here (run_peer). No effects were applied.'
    )
  })
})
