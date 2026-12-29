import '../emulation/xterm-env-polyfill'
import { expect, it } from 'vitest'
import { DaemonPtyProcessInspection } from '../providers/adapter/daemon-pty-process-inspection'
import { Session } from './session'
import type { SessionOptions } from './session-options'

function proofSession(
  confirm: () => Promise<boolean>,
  shellPath = '/bin/sh',
  opts: Partial<SessionOptions> = {}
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
      confirmShellForeground: confirm,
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
  return { session, emit }
}

async function isStaleAfter(
  output: readonly string[],
  shellPath = '/bin/sh',
  opts: Partial<SessionOptions> = {}
) {
  const { session, emit } = proofSession(async () => true, shellPath, opts)
  try {
    output.forEach((chunk) => emit(chunk))
    return await session.confirmMouseTrackingStale()
  } finally {
    session.dispose()
  }
}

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

it.each([
  [true, true],
  [true, false],
  [false, true],
  [false, false]
])(
  'rejects pre-input paints held by foreground proof (same chunk %s, confirmed %s)',
  async (same, confirmed) => {
    const proof = Promise.withResolvers<boolean>()
    let pending = false
    const { session, emit } = proofSession(() => {
      pending = true
      return proof.promise
    })
    const line = '─'.repeat(80)
    const frame = `\x1b[2J\x1b[H${line}\r\n❯ \x1b7\r\n${line}\x1b8`
    const read = async () => (await session.verifyComposer())?.visibleProjection.composer
    try {
      emit(frame)
      const initial = await read()
      let released = ''
      session.attachClient({
        onData: (data) => {
          released += data
        },
        onExit: () => {}
      })
      expect(initial).toMatchObject({ state: 'empty', incarnationId: session.incarnationId })
      emit('\x1b[?1049h')
      const mark = '\x1b]133;D;1\x07'
      if (!same) {
        emit(mark)
      }
      emit((same ? mark : '') + frame)
      expect(pending).toBe(true)
      expect(released).not.toContain(frame)
      session.write('x')
      expect(await read()).toBeUndefined()
      proof.resolve(confirmed)
      await session.settleShellOwnershipConfirmation()
      expect(released).toContain(frame)
      expect((await read())?.state).toBe('unknown')
      emit('\x1b7\x1b[9;1Hclock\x1b8')
      expect(await read()).toMatchObject({ state: 'unknown', reason: 'input-pending' })
      emit(frame.replace('❯ ', '❯ 中文\r\n  草稿'))
      const restored = await read()
      expect(restored).toMatchObject({ state: 'text' })
      if (initial?.state !== 'empty' || restored?.state !== 'text') {
        throw new Error('Missing bound observations')
      }
      expect(restored.inputRevision).not.toEqual(initial.inputRevision)
      emit('\x1b7\x1b[9;1Htick\x1b8')
      expect(await read()).toEqual(restored)
      const late = read()
      session.write('y')
      expect(await late).toBeUndefined()
      // Confirmed shell recovery may already have grounded the alternate screen.
      emit('\x1b[?1049h')
      emit(frame)
      expect(session.getVisibleProjection()?.modes.alternateScreen).toBe(true)
      expect(await read()).toMatchObject({ state: 'empty' })
      emit('\x1b[?1049l')
      expect((await read())?.state).not.toBe('empty')
      emit(frame.slice(0, 50))
      session.write('z')
      emit(frame.slice(50))
      expect(await read()).toMatchObject({ state: 'unknown', reason: 'input-pending' })
      emit(frame.slice(0, 3))
      expect(await read()).toBeUndefined()
      emit(frame.slice(3))
      expect(await read()).toMatchObject({ state: 'empty' })
      session.resize(90, 24)
      expect(await read()).toMatchObject({ state: 'unknown' })
    } finally {
      proof.resolve(false)
      session.dispose()
    }
  }
)
