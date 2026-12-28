import '../emulation/xterm-env-polyfill'
import { expect, it } from 'vitest'
import { DaemonPtyProcessInspection } from '../providers/adapter/daemon-pty-process-inspection'
import { Session } from './session'
import { hydrateOutputPlaneHandoverState } from './session-handover-state'
import type { SessionOptions } from './session-options'

function createSession(
  shellPath: string,
  opts: Partial<SessionOptions>,
  overrides?: Partial<SessionOptions['subprocess']>
) {
  let emit: (data: string) => void = () => {}
  const session = new Session({
    sessionId: 'mouse-proof',
    subprocess: {
      pid: 4242,
      shellPath,
      write: () => {},
      resize: () => {},
      kill: () => {},
      forceKill: () => {},
      terminateOwnedTree: () => 'unavailable',
      signal: () => {},
      getForegroundProcess: () => null,
      confirmShellForeground: async () => true,
      dispose: () => {},
      onData: (cb) => {
        emit = cb
        return { dispose: () => {} }
      },
      onExit: () => ({ dispose: () => {} }),
      ...overrides
    },
    cols: 80,
    rows: 24,
    shellReadySupported: false,
    ...opts
  })
  return { session, emit }
}

/** A session whose shell the host proves alone in front, after it printed `output`. */
async function isStaleAfter(
  output: readonly string[],
  shellPath = '/bin/sh',
  opts: Partial<SessionOptions> = {}
): Promise<boolean> {
  const { session, emit } = createSession(shellPath, opts)
  try {
    output.forEach((chunk) => emit(chunk))
    return await session.confirmMouseTrackingStale()
  } finally {
    session.dispose()
  }
}

const MOUSE_ON = '\x1b[?1003h'

it.each([
  { foreground: 'shell', pgid: 4242, split: true, visible: 'history', alternate: false },
  { foreground: 'silent job', pgid: 4244, split: false, visible: 'fullscreen', alternate: true }
])(
  'keeps the $foreground screen and mouse mode on a prompt after handover',
  async ({ pgid, split, visible, alternate }) => {
    const shellPath = '/bin/sh'
    const live = createSession(
      shellPath,
      {},
      {
        rustPtyMeta: {
          ptyId: 7,
          pid: 4242,
          hasJob: false,
          usesSystemConpty: false,
          shellPath,
          shellCwd: '/',
          reportsChildExitStatus: true,
          startupCommandDeliveredInShellArgs: false,
          getUtf8Carry: () => Buffer.alloc(0),
          getForegroundProcessGroup: () => 4243,
          detachLocally: () => {}
        }
      }
    )
    let adopted: Session | undefined
    try {
      live.emit(`history\r\n\x1b]133;C\x07\x1b[?1049h${MOUSE_ON}\x1b[Hfullscreen`)
      const record = await live.session.exportHandoverRecord()
      if (!record) {
        throw new Error('Missing handover checkpoint')
      }
      const next = createSession(
        shellPath,
        {
          handoverOutput: hydrateOutputPlaneHandoverState(record.output),
          shellMarkHistoryUnknown: true
        },
        {
          readForegroundGroup: () => 4242,
          readForegroundGroupAsync: async () => pgid
        }
      )
      adopted = next.session
      const exit = '\x1b]133;D;137\x07\x1b]133;'
      if (split) {
        next.emit(exit)
        await adopted.settleShellOwnershipConfirmation()
      }
      next.emit(`${split ? '' : exit}A\x07prompt$ `)
      await adopted.settleShellOwnershipConfirmation()
      const snapshot = adopted.getSnapshot()
      expect(snapshot?.snapshotAnsi).toContain(visible)
      expect(snapshot?.snapshotAnsi).toContain('prompt$')
      expect(snapshot?.modes.alternateScreen).toBe(alternate)
      expect(snapshot?.modes.mouseTracking).toBe(alternate)
    } finally {
      adopted?.dispose()
      live.session.dispose()
    }
  }
)

// A wrong yes switches the mouse off in a program that is still running.
it('proves mouse tracking stale only for a shell known never to have sent an OSC 133 mark', async () => {
  expect(await isStaleAfter(['$ ', MOUSE_ON])).toBe(true)
  expect(await isStaleAfter(['\x1b]133;A\x07% ', MOUSE_ON])).toBe(false)
  expect(await isStaleAfter(['\x1b]13', '3;C\x1b\\', MOUSE_ON, '\x1bc'])).toBe(false)
  expect(await isStaleAfter([MOUSE_ON], '/bin/sh', { shellMarkHistoryUnknown: true })).toBe(false)
  expect(await isStaleAfter([MOUSE_ON], 'C:\\Program Files\\Git\\bin\\bash.exe')).toBe(false)
})

// The renderer asks again every 2 s, so falling back to confirmShellForeground would scan processes each time.
it('asks an older daemon for no process inspection', async () => {
  const requested: string[] = []
  const inspection = new DaemonPtyProcessInspection({
    protocolVersion: 75,
    request: async (type: string) => {
      requested.push(type)
      throw new Error(`Unknown request type: ${type}`)
    }
  })
  expect(await inspection.confirmMouseTrackingStale('pty-1')).toBe(false)
  expect(requested).toEqual(['confirmMouseTrackingStale'])
})
