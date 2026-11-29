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

const SESSION = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

describe('a paired Orca refused a subject outside the Run it coordinates', () => {
  it("names the owning Run and its current coordinator's session address", () => {
    const text = peerRunFenceRefusal(
      db({
        run_owner: {
          coordinator_handle: 'term_coord',
          coordinator_orca_session_id: SESSION,
          coordinator_orca_session_id_generation: 4,
          consumer_generation: 4
        }
      }),
      'ctx_terra',
      'run_owner',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the peer Run is read.
      peer as never
    )
    expect(text).toBe(
      `ctx_terra belongs to Run run_owner (coordinator: orca_session_id:${SESSION}), not Mac's Run (run_peer). Only that Run's coordinator can change it. No effects were applied.`
    )
  })

  it('names no coordinator whose identity is stale or not this caller’s to read', () => {
    const stale = peerRunFenceRefusal(
      db({
        run_owner: {
          coordinator_handle: 'term_coord',
          coordinator_orca_session_id: SESSION,
          coordinator_orca_session_id_generation: 3,
          consumer_generation: 4
        }
      }),
      'ctx_terra',
      'run_owner',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
      peer as never
    )
    expect(stale).toBe(
      "ctx_terra belongs to Run run_owner, not Mac's Run (run_peer). Only that Run's coordinator can change it. No effects were applied."
    )
    expect(stale).not.toContain('term_coord')
    const otherPeer = peerRunFenceRefusal(
      db({}, { run_other: { home_label: 'Laptop' } }),
      'ctx_terra',
      'run_other',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
      peer as never
    )
    expect(otherPeer).not.toContain('Laptop')
    expect(otherPeer).toMatch(/No effects were applied\.$/)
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
      "orca_session_id:x is in no Run here, not Mac's Run (run_peer). No effects were applied."
    )
  })
})
