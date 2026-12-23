import { Terminal } from '@xterm/headless'
import { expect, it } from 'vitest'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { writeHeadlessTerminal } from '../test-fixtures/pty-connection-test-async'
import { bindFreshSpawnFollowReset } from './fresh-spawn-follow-reset'

it.each([
  { name: 'unrecognized TUI', alt: true, agent: false, ended: false, shell: false, keep: true },
  { name: 'known agent', alt: false, agent: true, ended: false, shell: false, keep: true },
  { name: 'ordinary shell', alt: false, agent: false, ended: false, shell: false, keep: false },
  {
    name: 'dead TUI with a stale agent title',
    alt: true,
    agent: true,
    ended: false,
    shell: true,
    keep: false
  },
  { name: 'cold restore', alt: true, agent: true, ended: true, shell: false, keep: false }
])(
  'restores focus and mouse reporting according to ownership: $name',
  async ({ alt, agent, ended, shell, keep }) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: with explicit screen state the reset reads only the agent signal.
    const session = {
      shouldPreserveAgentReattachModes: () => agent
    } as unknown as ConnectPanePtySession
    bindFreshSpawnFollowReset(session)
    const term = new Terminal({ allowProposedApi: true })
    try {
      const payload = `${alt ? '\x1b[?1049h' : ''}\x1b[?1004h\x1b[?1002h\x1b[?25l`
      const reset = session.chooseReattachReplayReset(
        payload,
        ended,
        alt,
        shell ? 'shell' : undefined
      )
      // Query DECTCEM after replay to check the cursor the next process sees.
      const replies: string[] = []
      term.onData((data) => replies.push(data))
      await writeHeadlessTerminal(term, `${payload}${reset}\x1b[?25$p`)
      expect(replies).toEqual([agent && keep ? '\x1b[?25;2$y' : '\x1b[?25;1$y'])
      expect(term.modes.sendFocusMode).toBe(keep)
      expect(term.modes.mouseTrackingMode).toBe(keep ? 'drag' : 'none')
      if (shell) {
        expect(term.buffer.active.type).toBe('normal')
      }
    } finally {
      term.dispose()
    }
  }
)
