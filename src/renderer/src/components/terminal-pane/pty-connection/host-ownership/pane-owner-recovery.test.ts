import { describe, expect, it, vi } from 'vitest'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { armPaneOwnerRetry } from './pane-owner-recovery'

vi.mock('../startup/pane-resume-owned-elsewhere', () => ({
  skipPaneResumeOwnedElsewhere: () => false
}))

function heldPane(): { session: ConnectPanePtySession; transport: Partial<PtyTransport> } {
  const transport: Partial<PtyTransport> = {}
  const session = {
    runtimeEnvironmentId: null,
    disposed: false,
    transportStreamGeneration: 1,
    pane: { id: 1 },
    transport,
    deps: { paneTransportsRef: { current: new Map([[1, transport]]) } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the retry reads only these fields.
  return { session: session as unknown as ConnectPanePtySession, transport }
}

describe('a held pane’s Retry', () => {
  it('resolves with the retried attach’s outcome, not when it starts', async () => {
    const { session, transport } = heldPane()
    let settle: (reopened: boolean) => void = () => {}
    const retry = vi.fn(() => new Promise<boolean>((resolve) => (settle = resolve)))
    armPaneOwnerRetry(session, 1, retry)

    let outcome: boolean | undefined
    void transport.retryPaneOwner?.()?.then((reopened) => (outcome = reopened))
    await Promise.resolve()
    expect(retry).toHaveBeenCalledOnce()
    expect(outcome).toBeUndefined()

    settle(false)
    await vi.waitFor(() => expect(outcome).toBe(false))
  })

  it('arms nothing once the pane moved on', () => {
    const { session, transport } = heldPane()
    const retry = vi.fn(async () => true)
    armPaneOwnerRetry(session, 1, retry)
    session.transportStreamGeneration = 2
    expect(transport.retryPaneOwner?.()).toBeNull()
    expect(transport.retryRecovery?.()).toBe(false)
    expect(retry).not.toHaveBeenCalled()
  })
})
