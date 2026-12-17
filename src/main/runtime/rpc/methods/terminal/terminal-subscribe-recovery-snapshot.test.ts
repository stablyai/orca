import { expect, it, vi } from 'vitest'
import { sendTerminalCreditRecoverySnapshot } from './terminal-subscribe-recovery-snapshot'
import type {
  TerminalSubscribeBinaryState,
  TerminalSubscriptionArgs
} from './terminal-subscribe-types'

const { capture, publish } = vi.hoisted(() => ({ capture: vi.fn(), publish: vi.fn() }))
vi.mock('./terminal-snapshot-publication', () => ({
  mobileSnapshotByteBudget: () => 1024,
  serializeBudgetedMobileSnapshot: capture,
  sendSnapshotFrames: publish
}))

function fixture() {
  capture.mockReset()
  publish.mockReset().mockReturnValue({ bytes: 0, chunks: 0, scrollbackRows: 0 })
  const flush = vi.fn()
  const release = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the binary recovery fields are used by this helper.
  const state = {
    streamId: 1,
    resizeGeneration: 0,
    closed: false,
    displayMode: 'auto',
    outputBatcher: { flush },
    sendFrame: vi.fn()
  } as unknown as TerminalSubscribeBinaryState
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the serializer and registration are intercepted for this test.
  const args = {
    params: { terminal: 'term_fixture' },
    registration: { release }
  } as unknown as TerminalSubscriptionArgs
  return { args, state, flush, release }
}

it('retries a capture invalidated by a row resize before publishing or releasing held output', async () => {
  const { args, state, flush, release } = fixture()
  capture.mockImplementationOnce(async () => {
    state.resizeGeneration++
    return { cols: 80, rows: 24, data: 'stale', seq: 36 }
  })
  capture.mockResolvedValueOnce({ cols: 80, rows: 30, data: 'current', seq: 42 })
  await expect(sendTerminalCreditRecoverySnapshot(args, state)).resolves.toBe(42)
  expect(capture).toHaveBeenCalledTimes(2)
  expect(publish).toHaveBeenCalledExactlyOnceWith(
    state.sendFrame,
    expect.objectContaining({ data: 'current', rows: 30 })
  )
  expect(flush).toHaveBeenCalledOnce()
  expect(release).not.toHaveBeenCalled()
})

it('ends a stream after bounded repeated invalidations without publishing a stale snapshot', async () => {
  const { args, state, release } = fixture()
  capture.mockImplementation(async () => {
    state.resizeGeneration++
    return { cols: 80, rows: 24, data: 'stale', seq: 36 }
  })
  await expect(sendTerminalCreditRecoverySnapshot(args, state)).resolves.toBeUndefined()
  expect(capture).toHaveBeenCalledTimes(3)
  expect(publish).not.toHaveBeenCalled()
  expect(release).toHaveBeenCalledOnce()
})
