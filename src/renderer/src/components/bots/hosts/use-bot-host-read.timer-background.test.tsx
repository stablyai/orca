// @vitest-environment happy-dom
// QA: a paired Mac kept a relayed WSL host awake with bot reads every 2 min while nobody used it.
// A bot view's timer re-read (paired Activity) is the window's own: it goes out background, and a
// person's gesture on that host still counts as use.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { callBotRpc } from '@/lib/bot-hosts'
import { createBotHostRead, useBotHostRead } from './use-bot-host-read'

const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'win',
  hostEnvironmentId: 'wsl:bots1'
})
const sent = new Array<{ method: string; background?: boolean }>()

afterEach(() => {
  cleanup()
  sent.length = 0
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('sends a bot view’s timer re-read of a relayed WSL host as background', async () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  vi.stubGlobal('navigator', { userActivation: { isActive: false } })
  vi.stubGlobal(
    'window',
    Object.assign(window, {
      api: {
        runtimeEnvironments: {
          call: async (request: { method: string; background?: boolean }) => {
            sent.push({ method: request.method, background: request.background })
            return {
              id: request.method,
              ok: true,
              result: { n: sent.length },
              _meta: { runtimeId: 'bots1' }
            }
          }
        }
      }
    })
  )
  // A paired machine's bot, listed under the relayed host it runs on.
  const bot = Object.assign(
    makeTestBot({ handedPairedWorkspaces: [{ environmentId: 'paired', worktreeId: 'w1' }] }),
    { hostId: toRuntimeExecutionHostId(RELAYED) }
  )
  const read = createBotHostRead<number>(
    'bots.chatTree',
    () => 0,
    'test read failed',
    ['items'],
    0,
    false,
    {
      partsOf: () => null,
      maxParts: 1,
      load: async (ref) =>
        (
          await callBotRpc<{ n: number }>(ref, 'bots.chatTree', undefined, {
            skipCompatibilityCheck: true
          })
        ).n
    }
  )

  renderHook(() => useBotHostRead(read, bot))
  await act(() => vi.advanceTimersByTimeAsync(0))
  const opened = sent.length
  expect(opened).toBeGreaterThan(0)

  // The paired-Activity timer fires: its re-read is nobody's use of the host.
  await act(() => vi.advanceTimersByTimeAsync(15_000))
  expect(sent.length).toBeGreaterThan(opened)
  expect(sent.slice(opened)).toEqual([{ method: 'bots.chatTree', background: true }])
})
