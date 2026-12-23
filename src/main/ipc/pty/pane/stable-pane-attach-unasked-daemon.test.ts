import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionNotFoundError } from '../../../daemon/protocol/daemon-errors'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { PANE_NOT_LIVE_ERROR } from '../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import { attemptStablePaneAttach } from './stable-pane-attach'
import type { StablePaneOwner } from './stable-owner'

const witness = vi.hoisted(() => ({
  verdict: true,
  onCheck: (): void => {}
}))
vi.mock('./unasked-daemon-pane-owner', () => ({
  mayUnaskedDaemonOwnMissedPane: async () => {
    witness.onCheck()
    return witness.verdict
  }
}))

const OWNER: StablePaneOwner = { tabId: 'tab', leafId: 'leaf', ptyId: 'pty-old' }
const REPLACEMENT: StablePaneOwner = { tabId: 'tab', leafId: 'leaf', ptyId: 'pty-new' }

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the attach-only probe is the only call.
const missingHost = {
  spawn: async () => {
    throw new SessionNotFoundError(OWNER.ptyId)
  }
} as unknown as IPtyProvider

function attach(resolveOwner: () => StablePaneOwner | null, attachOnlyView?: true) {
  return attemptStablePaneAttach({
    runtime: undefined,
    provider: missingHost,
    spawnOptions: { cols: 80, rows: 24 },
    owner: OWNER,
    resolveOwner,
    ...(attachOnlyView ? { attachOnlyView } : {})
  })
}

describe('a miss while a daemon no adapter asked may still run the pane', () => {
  beforeEach(() => {
    witness.verdict = true
    witness.onCheck = () => {}
  })

  it('holds instead of starting a second copy', async () => {
    await expect(attach(() => OWNER)).rejects.toThrow(
      'terminal_pane_owner_unverified_unasked_daemon'
    )
  })

  it('goes on to the fresh start when no such daemon may run', async () => {
    witness.verdict = false
    // The release clears the binding, so only the recheck before it still sees the owner.
    let reads = 0
    await expect(attach(() => (reads++ === 0 ? OWNER : null))).resolves.toEqual({ absent: true })
  })

  it.each([true, false])(
    'yields to an owner that took the pane during the check (may run: %s)',
    async (verdict) => {
      witness.verdict = verdict
      let current = OWNER
      witness.onCheck = () => {
        current = REPLACEMENT
      }
      await expect(attach(() => current)).resolves.toEqual({ lostTo: REPLACEMENT })
    }
  )

  it('keeps the existing outcome when the owner vanished during the check', async () => {
    await expect(attach(() => null)).resolves.toEqual({ absent: true })
  })

  it('leaves a view-only miss to main', async () => {
    await expect(attach(() => OWNER, true)).rejects.toThrow(PANE_NOT_LIVE_ERROR)
  })
})
