import { afterEach, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { registerBoundPty } from '../layout/bind-first-pane.test-fixture'
import type { RuntimeTerminalAgentStatusEvent } from './terminal-agent-status-events'

afterEach(() => {
  vi.useRealTimers()
})

it('marks the done a lease tick settles from an unrefreshed child hold as a lapse', async () => {
  vi.useFakeTimers()
  const events: RuntimeTerminalAgentStatusEvent[] = []
  const runtime = new OrcaRuntimeService(partialRuntimeStore({}), undefined, {
    onTerminalAgentStatus: (event) => events.push(event)
  })
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => ({ cols: 80, rows: 24 })
  })
  const ptyId = 'pty-pi-held'
  try {
    registerBoundPty(runtime, ptyId, 'repo::/wt', null, {
      tabId: 'tab_pi',
      leafId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      terminalHandle: 'term_pi'
    })
    runtime.onPtyData(
      ptyId,
      '\x1b]7501;state=working:app=pi\x1b\\\x1b]7501;state=working:id=subagents/run1:app=pi-subagents\x1b\\\x1b]7501;state=done:app=pi\x1b\\',
      1
    )
    expect(events.at(-1)?.payload).toMatchObject({ state: 'working', mainAgent: { state: 'done' } })
    events.length = 0

    await vi.advanceTimersByTimeAsync(30 * 60 * 1000)

    expect(
      events.map(({ payload, lapsesProgramStatusChildHold }) => ({
        state: payload.state,
        lapsesProgramStatusChildHold
      }))
    ).toEqual([{ state: 'done', lapsesProgramStatusChildHold: true }])
  } finally {
    await runtime.onPtyExit(ptyId, 0)
  }
})
