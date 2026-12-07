import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { waitForCarriedWorkerReady } from './carried-worker-prompt-readiness'

const FIXED_TEST_TIME_MS = 1_767_225_600_000

describe('waitForCarriedWorkerReady', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('honors an already-aborted signal before returning a stored brief fetch', async () => {
    const runtime = new OrcaRuntimeService(null)
    const onBriefWon = vi.fn()
    const controller = new AbortController()
    controller.abort()

    await expect(
      waitForCarriedWorkerReady(
        runtime,
        'term_worker',
        {
          agent: 'codex',
          hasFetchedBrief: () => true,
          onBriefFetched: () => () => undefined,
          onBriefWon
        },
        10_000,
        controller.signal
      )
    ).rejects.toThrow('request_aborted')
    expect(onBriefWon).not.toHaveBeenCalled()
  })

  it('dismisses Antigravity startup announcement cards on carried launches while surfacing non-announcement dialogs immediately', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_TEST_TIME_MS)

    const runtime = new OrcaRuntimeService(null)
    let waitCalls = 0
    vi.spyOn(runtime, 'waitForTerminal').mockImplementation((_handle, opts) => {
      waitCalls += 1
      if (waitCalls === 1) {
        return Promise.resolve({
          handle: 'term_worker',
          condition: 'tui-idle',
          satisfied: false,
          status: 'running',
          exitCode: null,
          blockedReason: 'agent-startup-menu-prompt'
        })
      }
      return new Promise((_resolve, reject) => {
        opts?.signal?.addEventListener('abort', () => reject(new Error('request_aborted')), {
          once: true
        })
      })
    })
    vi.spyOn(runtime, 'getTerminalPtyIdForHandle').mockReturnValue(null)
    vi.spyOn(runtime, 'readTerminal').mockResolvedValue({
      handle: 'term_worker',
      status: 'running',
      tail: ['New version available', '| esc to dismiss', '──────────', '>', '──────────'],
      truncated: false,
      nextCursor: null
    })
    const sendSpy = vi.spyOn(runtime, 'sendTerminal').mockResolvedValue({
      handle: 'term_worker',
      accepted: true,
      bytesWritten: 1
    })

    let briefListener: (() => void) | undefined
    let fetched = false
    const waitPromise = waitForCarriedWorkerReady(
      runtime,
      'term_worker',
      {
        agent: 'antigravity',
        hasFetchedBrief: () => fetched,
        onBriefFetched: (listener) => {
          briefListener = listener
          return () => {
            briefListener = undefined
          }
        }
      },
      10_000
    )

    // Allow dismissAntigravityAnnouncementBanners to send Esc and enter the post-dismiss recheck.
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sendSpy).toHaveBeenCalledWith(
      'term_worker',
      { text: '\x1b' },
      expect.objectContaining({ inputKind: 'launch' })
    )
    expect(waitCalls).toBe(2)

    fetched = true
    briefListener?.()
    expect(await waitPromise).toMatchObject({ satisfied: true, status: 'running' })

    // Non-announcement dialogs (such as sign-in) must still surface immediately without sending Esc.
    sendSpy.mockClear()
    vi.spyOn(runtime, 'waitForTerminal').mockResolvedValueOnce({
      handle: 'term_worker',
      condition: 'tui-idle',
      satisfied: false,
      status: 'running',
      exitCode: null,
      blockedReason: 'agent-sign-in-prompt'
    })
    const blocked = await waitForCarriedWorkerReady(
      runtime,
      'term_worker',
      {
        agent: 'antigravity',
        hasFetchedBrief: () => false,
        onBriefFetched: () => () => undefined
      },
      10_000
    )
    expect(blocked).toMatchObject({
      satisfied: false,
      blockedReason: 'agent-sign-in-prompt'
    })
    expect(sendSpy).not.toHaveBeenCalled()
  })
})
