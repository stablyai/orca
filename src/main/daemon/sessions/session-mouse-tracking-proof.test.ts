import '../emulation/xterm-env-polyfill'
import { expect, it } from 'vitest'
import { DaemonPtyProcessInspection } from '../providers/adapter/daemon-pty-process-inspection'
import { Session } from './session'
import type { SessionOptions } from './session-options'

function createShell(
  shellPath: string,
  opts: Partial<SessionOptions>,
  foreground = Promise.resolve(true)
) {
  let input = ''
  let emit: (data: string) => void = () => {}
  const session = new Session({
    sessionId: 'mouse-proof',
    subprocess: {
      pid: 4242,
      shellPath,
      write: (data) => {
        input += data
      },
      resize: () => {},
      kill: () => {},
      forceKill: () => {},
      terminateOwnedTree: () => 'unavailable',
      signal: () => {},
      getForegroundProcess: () => null,
      confirmShellForeground: () => foreground,
      dispose: () => {},
      onData: (cb) => {
        emit = cb
        return { dispose: () => {} }
      },
      onExit: () => ({ dispose: () => {} })
    },
    cols: 80,
    rows: 24,
    shellReadySupported: false,
    ...opts
  })
  return { session, emit, input: () => input }
}

/** A session whose shell the host proves alone in front, after it printed output. */
async function isStaleAfter(
  output: readonly string[],
  shellPath = '/bin/sh',
  opts: Partial<SessionOptions> = {}
): Promise<boolean> {
  const { session, emit } = createShell(shellPath, opts)
  try {
    output.forEach((chunk) => emit(chunk))
    return await session.confirmMouseTrackingStale()
  } finally {
    session.dispose()
  }
}

it('keeps a dead program’s focus report out of the next shell command', async () => {
  const foreground = Promise.withResolvers<boolean>()
  const { session, emit, input } = createShell('/bin/sh', {}, foreground.promise)
  try {
    emit('\x1b]133;C\x07\x1b[?1004h')
    session.reportFocusLost()
    emit('\x1b]133;D;1\x07')
    const ready = session.prepareInput()
    foreground.resolve(true)
    await session.settleShellOwnershipConfirmation()
    emit('sh$ ')
    await ready
    session.write('echo ok\r')
    expect(input()).toBe('\x1b[Oecho ok\r')
  } finally {
    session.dispose()
  }
})

const MOUSE_ON = '\x1b[?1003h'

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
