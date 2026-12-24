import { Terminal } from '@xterm/headless'
import { expect, it, vi } from 'vitest'
import { createTerminalStructuralReplayCoordinator } from '@/lib/pane-manager/terminal-replay/terminal-structural-replay-coordinator'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { flushAsyncTicks, writeHeadlessTerminal } from '../test-fixtures/pty-connection-test-async'
import { bindFreshSpawnFollowReset } from './fresh-spawn-follow-reset'
import {
  bindBeginReattachLiveDataDeferral,
  bindReattachLiveDataDeferral
} from './reattach-live-data-deferral'
import { bindReplayDataDrain } from './replay-data-drain'

it('retires queued replay when the pane is disposed before the replay starts', async () => {
  const coordinator = createTerminalStructuralReplayCoordinator({})
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: disposal skips rendering, so only queue and deferral state is needed.
  const session = {
    transport: { getPtyId: () => 'pty-1' },
    transportStreamGeneration: 1,
    structuralReplayCoordinator: coordinator,
    replayWriteQueue: Promise.resolve(),
    reattachLiveDataDeferralDepth: 0,
    disposed: false
  } as unknown as ConnectPanePtySession
  bindBeginReattachLiveDataDeferral(session)
  bindReattachLiveDataDeferral(session)
  bindReplayDataDrain(session)
  session.pendingReplayData = {
    ptyId: 'pty-1',
    generation: 1,
    streamGeneration: 1,
    data: 'hello'
  }
  session.scheduleReplayDataDrain()
  const queued = session.replayWriteQueue
  session.disposed = true
  coordinator.dispose()

  try {
    await queued
    expect(session.replayWriteQueue).toBe(queued)
    expect(session.pendingReplayData).toBeNull()
    expect(session.reattachLiveDataDeferralDepth).toBe(0)
  } finally {
    // Bound cleanup even if a regression queues another drain.
    session.pendingReplayData = null
    await session.replayWriteQueue
  }
})

it.each([
  { name: 'focused live alternate-screen TUI', focusIn: true },
  { name: 'unfocused live alternate-screen TUI', focused: false, focusIn: false },
  { name: 'live TUI that never armed focus reporting', armed: false, focusIn: false },
  { name: 'focused live agent', alt: false, agent: true, focusIn: true },
  { name: 'shell with stale focus reporting', alt: false, focusIn: false },
  { name: 'dead TUI under a proven shell', agent: true, shell: true, focusIn: false },
  { name: 'cold restore of a dead TUI', agent: true, ended: true, focusIn: false }
])(
  'sends the focus-in a focused pane missed only when the reset kept a live owner: $name',
  async ({
    focusIn,
    alt = true,
    agent = false,
    armed = true,
    ended = false,
    focused = true,
    shell = false
  }) => {
    const term = new Terminal({ allowProposedApi: true })
    const textarea = {}
    Object.assign(term, { textarea })
    vi.stubGlobal('document', { activeElement: focused ? textarea : null })
    const sent: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the focus-in path reads only this transport, generation and agent state.
    const session = {
      disposed: false,
      pane: { terminal: term },
      transport: { getPtyId: () => 'pty-1', sendInput: (data: string) => sent.push(data) },
      transportStreamGeneration: 1,
      reattachReplayPayloadSignalGeneration: 1,
      reattachReplayPayloadHasCursorAgentSignal: false,
      shouldPreserveAgentReattachModes: () => agent,
      hasLiveAgentReattachStatusOrTitleSignal: () => agent
    } as unknown as ConnectPanePtySession
    bindFreshSpawnFollowReset(session)
    bindReplayDataDrain(session)
    try {
      const payload = `${alt ? '\x1b[?1049h' : ''}${armed ? '\x1b[?1004h' : ''}`
      const reset = session.chooseReattachReplayReset(
        payload,
        ended,
        alt,
        shell ? 'shell' : undefined
      )
      await writeHeadlessTerminal(term, `${payload}${reset}`)
      session.sendFocusedReattachFocusInAfterReplay('pty-1', 1)
      // xterm runs write callbacks in order, so the focus-in check has run once this parses.
      await writeHeadlessTerminal(term, '')
      await flushAsyncTicks()
      expect(sent).toEqual(focusIn ? ['\x1b[I'] : [])
    } finally {
      vi.unstubAllGlobals()
      term.dispose()
    }
  }
)
