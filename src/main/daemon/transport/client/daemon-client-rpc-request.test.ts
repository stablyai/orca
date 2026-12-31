import { describe, expect, it, vi } from 'vitest'
import type { Socket } from 'node:net'
import { requestDaemonRpc } from './daemon-client-rpc-request'
import { DaemonPendingRequests } from './daemon-client-pending-requests'
import { DaemonRequestTimeoutError } from '../../protocol/daemon-errors'

/** A relayWrite whose fake daemon has not answered yet. */
function relayWrite(timeoutMs: number | null) {
  const pendingRequests = new DaemonPendingRequests()
  const written: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: requestDaemonRpc writes to the socket and reads `destroyed` only.
  const socket = {
    destroyed: false,
    write: (data: unknown) => {
      written.push(data)
      return true
    }
  } as unknown as Socket
  const result = requestDaemonRpc({
    socket,
    pendingRequests,
    id: 'req-1',
    type: 'relayWrite',
    payload: { relayId: 'relay-1', data: '{"type":"user"}\n' },
    timeoutMs,
    unmatchedCancelGraceMs: 50,
    onCreateCancellationFailure: () => {},
    settleCreateCancellation: async () => ({ canceled: false })
  })
  return { result, pendingRequests, written }
}

describe('relay writes wait for a slow daemon', () => {
  it('keeps waiting past 10 s and resolves on the late reply', async () => {
    vi.useFakeTimers()
    try {
      const { result, pendingRequests, written } = relayWrite(null)
      const settled = vi.fn()
      void result.then(settled, settled)
      await vi.advanceTimersByTimeAsync(11_000)
      expect(written).toHaveLength(1)
      expect(settled).not.toHaveBeenCalled()

      pendingRequests.settle({ id: 'req-1', ok: true, payload: {} })
      await expect(result).resolves.toEqual({})
    } finally {
      vi.useRealTimers()
    }
  })

  it('negative control: a timed request still fails when no reply arrives', async () => {
    vi.useFakeTimers()
    try {
      const { result } = relayWrite(10)
      const assertion = expect(result).rejects.toBeInstanceOf(DaemonRequestTimeoutError)
      await vi.advanceTimersByTimeAsync(11_000)
      await assertion
    } finally {
      vi.useRealTimers()
    }
  })
})
