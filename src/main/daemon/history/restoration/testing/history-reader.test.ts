import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { HeadlessEmulator } from '../../../emulation/headless-emulator'
import { buildRehydrateSequences } from '../../../emulation/terminal-mode-rehydrate-sequences'
import { TerminalHistorySessionWriter } from '../../storage/terminal-history-session-writer'
import { coldRestorePayloadFromInfo } from '../cold-restore-payload-cache'
import { HistoryReader } from '../history-reader'
import { getHistorySessionDirName } from '../../storage/history-paths'
import type { SessionMeta } from '../../storage/terminal-history-metadata'
import { encodeLogBatch, encodeLogHeader } from '../../storage/terminal-history-log'

function createTestDir(): string {
  return mkdtempSync(join(tmpdir(), 'history-reader-test-'))
}

function writeSessionWithScrollback(
  basePath: string,
  sessionId: string,
  meta: SessionMeta,
  scrollback: string
): void {
  const dir = join(basePath, getHistorySessionDirName(sessionId))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta))
  writeFileSync(join(dir, 'scrollback.bin'), scrollback)
}

function writeSessionWithCheckpoint(
  basePath: string,
  sessionId: string,
  meta: SessionMeta,
  checkpoint: Record<string, unknown>
): void {
  const dir = join(basePath, getHistorySessionDirName(sessionId))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta))
  writeFileSync(join(dir, 'checkpoint.json'), JSON.stringify(checkpoint))
}

function makeMeta(overrides: Partial<SessionMeta> = {}): SessionMeta {
  return {
    cwd: '/home/user/project',
    cols: 80,
    rows: 24,
    startedAt: '2026-04-15T10:00:00Z',
    endedAt: null,
    exitCode: null,
    ...overrides
  }
}

function makeCheckpoint(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    snapshotAnsi: 'hello world\r\n$ ls\r\n',
    scrollbackAnsi: 'hello world\r\n',
    rehydrateSequences: '',
    cwd: '/home/user/project',
    cols: 80,
    rows: 24,
    modes: {
      bracketedPaste: false,
      mouseTracking: false,
      applicationCursor: false,
      alternateScreen: false
    },
    scrollbackLines: 0,
    checkpointedAt: '2026-04-15T11:00:00Z',
    ...overrides
  }
}

describe('HistoryReader', () => {
  let dir: string
  let reader: HistoryReader

  beforeEach(() => {
    dir = createTestDir()
    reader = new HistoryReader(dir)
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  describe('detectColdRestore — checkpoint.json', () => {
    it('keeps a live TUI’s active mouse protocol, encoding and focus across checkpoint replay', async () => {
      const sessionDir = join(dir, getHistorySessionDirName('live'))
      mkdirSync(sessionDir)
      writeFileSync(join(sessionDir, 'meta.json'), JSON.stringify(makeMeta()))
      const writer = new TerminalHistorySessionWriter(sessionDir, true)
      const live = new HeadlessEmulator({ cols: 80, rows: 24 })
      try {
        await live.write('\x1b[?1049h\x1b[?2004h\x1b[?1000h\x1b[?1002;1003;1004;10')
        await live.write('06h\x1b[?1000;1016l')
        await writer.checkpoint(live.getSnapshot())
      } finally {
        live.dispose()
      }

      const saved = await reader.detectColdRestore('live')
      expect(saved?.modes).toMatchObject({
        mouseTracking: true,
        mouseTrackingMode: 'any',
        sgrMouseMode: true,
        focusReporting: true
      })
      const liveModes = '\x1b[0m\x1b[?1049h\x1b[?2004h\x1b[?1004h\x1b[?1003h\x1b[?1006h'
      expect(saved?.rehydrateSequences).toBe(liveModes)
      await writer.appendIncrements(1, [
        { kind: 'output', data: 'redraw\x1b[?1002l\x1b[?1016l\x1b[?100' }
      ])
      const replayed = await reader.detectColdRestore('live')
      expect(replayed).toMatchObject({ pendingOutputSeq: 1, rehydrateSequences: liveModes })
      await writer.appendIncrements(2, [{ kind: 'output', data: '3;1004;1006l' }])
      const disabled = await reader.detectColdRestore('live')
      expect(disabled?.rehydrateSequences).toBe('\x1b[0m\x1b[?1049h\x1b[?2004h')
      expect(disabled?.modes).toMatchObject({ mouseTracking: false, focusReporting: false })
    })

    it('starts legacy checkpoints with focus off and grounds later app modes for a new shell', async () => {
      writeSessionWithCheckpoint(dir, 'legacy', makeMeta(), makeCheckpoint({ generation: 1 }))
      const legacy = await reader.detectColdRestore('legacy')
      expect(legacy?.snapshotAnsi).toContain('hello world')
      expect(buildRehydrateSequences(legacy!.modes)).toBe('')

      const log = join(dir, getHistorySessionDirName('legacy'), 'output.log')
      const enable = encodeLogBatch(1, [{ kind: 'output', data: '\x1b[?1003;1004;1006h' }])
      writeFileSync(log, Buffer.concat([encodeLogHeader(1), enable]))
      const app = await reader.detectColdRestore('legacy')
      expect(app?.rehydrateSequences).toBe('\x1b[?1004h\x1b[?1003h\x1b[?1006h')
      const shell = new HeadlessEmulator({ cols: 80, rows: 24 })
      try {
        await shell.write(coldRestorePayloadFromInfo(app!)!.scrollback)
        expect(shell.getSnapshot().modes).toMatchObject({
          mouseTracking: false,
          sgrMouseMode: false,
          focusReporting: false
        })
      } finally {
        shell.dispose()
      }
    })

    it.each([
      'null',
      '[]',
      JSON.stringify({ cwd: '/tmp', cols: 80, rows: 24 }),
      JSON.stringify(makeMeta({ cols: 1.5 })),
      JSON.stringify(makeMeta({ cols: 1_001 })),
      JSON.stringify(makeMeta({ rows: 501 }))
    ])('classifies structurally invalid metadata as unreadable: %s', async (metadata) => {
      const sessionDir = join(dir, getHistorySessionDirName('invalid-meta'))
      mkdirSync(sessionDir, { recursive: true })
      writeFileSync(join(sessionDir, 'meta.json'), metadata)
      writeFileSync(join(sessionDir, 'checkpoint.json'), JSON.stringify(makeCheckpoint()))

      expect(reader.probeRestorableHistory('invalid-meta')).toEqual({
        status: 'unreadable',
        sessionId: 'invalid-meta'
      })
      expect(await reader.detectColdRestoreState('invalid-meta')).toEqual({
        status: 'unreadable',
        sessionId: 'invalid-meta'
      })
    })

    it.each(['null', '[]', JSON.stringify({ snapshotAnsi: 'only recovery copy' })])(
      'classifies structurally invalid checkpoint JSON as unreadable: %s',
      async (checkpoint) => {
        const sessionDir = join(dir, getHistorySessionDirName('invalid-checkpoint'))
        mkdirSync(sessionDir, { recursive: true })
        writeFileSync(join(sessionDir, 'meta.json'), JSON.stringify(makeMeta()))
        writeFileSync(join(sessionDir, 'checkpoint.json'), checkpoint)

        expect(await reader.detectColdRestoreState('invalid-checkpoint')).toEqual({
          status: 'unreadable',
          sessionId: 'invalid-checkpoint'
        })
      }
    )

    it.each([
      makeCheckpoint({ cols: 1.5 }),
      makeCheckpoint({ cols: 1_001 }),
      makeCheckpoint({ rows: 501 }),
      makeCheckpoint({ scrollbackLines: -1 }),
      makeCheckpoint({ modes: { bracketedPaste: false } })
    ])('classifies unsafe checkpoint fields as unreadable', async (checkpoint) => {
      const sessionId = 'unsafe-checkpoint'
      writeSessionWithCheckpoint(dir, sessionId, makeMeta(), checkpoint)

      expect(await reader.detectColdRestoreState(sessionId)).toEqual({
        status: 'unreadable',
        sessionId
      })
    })

    it('falls back to scrollback.bin when checkpoint.json is corrupt', async () => {
      const sessionDir = join(dir, getHistorySessionDirName('bad-cp'))
      mkdirSync(sessionDir, { recursive: true })
      writeFileSync(join(sessionDir, 'meta.json'), JSON.stringify(makeMeta()))
      writeFileSync(join(sessionDir, 'checkpoint.json'), 'not json')
      writeFileSync(join(sessionDir, 'scrollback.bin'), 'fallback data\r\n')

      const detection = await reader.detectColdRestoreState('bad-cp')
      expect(detection.status).toBe('restored')
      if (detection.status !== 'restored') {
        throw new Error('expected fallback restore')
      }
      expect(detection.restoreInfo.snapshotAnsi).toBe('fallback data\r\n')
      expect(detection.restoreInfo.rehydrateSequences).toBe('')
      expect(detection.hasUnreadableRecovery).toBe(true)
    })
  })

  describe('detectColdRestore — scrollback.bin fallback (backward compatibility)', () => {
    it('restores from scrollback.bin when checkpoint.json is absent', async () => {
      writeSessionWithScrollback(dir, 'old-sess', makeMeta(), 'old format data\r\n')

      const info = await reader.detectColdRestore('old-sess')
      expect(info).not.toBeNull()
      expect(info!.snapshotAnsi).toContain('old format data')
      expect(info!.rehydrateSequences).toBe('')
      expect(info!.modes.bracketedPaste).toBe(false)
      expect(info!.modes.alternateScreen).toBe(false)
    })

    it('classifies a sole corrupt incremental log as unreadable', async () => {
      const sessionId = 'corrupt-log-only'
      const sessionDir = join(dir, getHistorySessionDirName(sessionId))
      mkdirSync(sessionDir, { recursive: true })
      writeFileSync(join(sessionDir, 'meta.json'), JSON.stringify(makeMeta()))
      writeFileSync(join(sessionDir, 'output.log'), 'not a terminal history log')

      expect(await reader.detectColdRestoreState(sessionId)).toEqual({
        status: 'unreadable',
        sessionId
      })
    })

    it('classifies an unsafe sole-log resize as unreadable', async () => {
      const sessionId = 'unsafe-log-resize'
      const sessionDir = join(dir, getHistorySessionDirName(sessionId))
      mkdirSync(sessionDir, { recursive: true })
      writeFileSync(join(sessionDir, 'meta.json'), JSON.stringify(makeMeta()))
      writeFileSync(
        join(sessionDir, 'output.log'),
        Buffer.concat([
          encodeLogHeader(0),
          encodeLogBatch(1, [{ kind: 'resize', cols: 1_001, rows: 24 }])
        ])
      )

      expect(await reader.detectColdRestoreState(sessionId)).toEqual({
        status: 'unreadable',
        sessionId
      })
    })

    it('flags a malformed current-generation log when checkpoint fallback restores', async () => {
      const sessionId = 'malformed-log-with-checkpoint'
      writeSessionWithCheckpoint(
        dir,
        sessionId,
        makeMeta(),
        makeCheckpoint({ generation: 1, snapshotAnsi: 'checkpoint fallback\r\n' })
      )
      const sessionDir = join(dir, getHistorySessionDirName(sessionId))
      writeFileSync(
        join(sessionDir, 'output.log'),
        Buffer.concat([
          encodeLogHeader(1),
          encodeLogBatch(1, [
            { kind: 'output', data: 'only post-checkpoint copy\r\n' },
            { kind: 'resize', cols: 1_001, rows: 24 }
          ])
        ])
      )

      const detection = await reader.detectColdRestoreState(sessionId)

      expect(detection.status).toBe('restored')
      if (detection.status === 'restored') {
        expect(detection.restoreInfo.snapshotAnsi).toContain('checkpoint fallback')
        expect(detection.hasUnreadableRecovery).toBe(true)
      }
    })

    it('flags a torn current-generation log while restoring its complete prefix', async () => {
      const sessionId = 'torn-log-with-checkpoint'
      writeSessionWithCheckpoint(
        dir,
        sessionId,
        makeMeta(),
        makeCheckpoint({ generation: 1, snapshotAnsi: 'checkpoint base\r\n' })
      )
      const fullLog = Buffer.concat([
        encodeLogHeader(1),
        encodeLogBatch(1, [{ kind: 'output', data: 'complete prefix\r\n' }]),
        encodeLogBatch(2, [{ kind: 'output', data: 'unique torn tail\r\n' }])
      ])
      writeFileSync(
        join(dir, getHistorySessionDirName(sessionId), 'output.log'),
        fullLog.subarray(0, -3)
      )

      const detection = await reader.detectColdRestoreState(sessionId)

      expect(detection.status).toBe('restored')
      if (detection.status === 'restored') {
        expect(detection.restoreInfo.snapshotAnsi).toContain('complete prefix')
        expect(detection.restoreInfo.snapshotAnsi).not.toContain('unique torn tail')
        expect(detection.hasUnreadableRecovery).toBe(true)
      }
    })

    it('rejects a failed log-replay continuation instead of restoring the checkpoint alone', async () => {
      const sessionId = 'continued-log'
      writeSessionWithCheckpoint(
        dir,
        sessionId,
        makeMeta(),
        makeCheckpoint({ generation: 1, snapshotAnsi: 'checkpoint base\r\n' })
      )
      writeFileSync(
        join(dir, getHistorySessionDirName(sessionId), 'output.log'),
        Buffer.concat([
          encodeLogHeader(1),
          encodeLogBatch(4, [{ kind: 'output', data: 'logged after checkpoint\r\n' }])
        ])
      )
      let offeredSeq: number | undefined

      await expect(
        reader.detectColdRestore(sessionId, {
          continueLogReplay: async (replayed) => {
            offeredSeq = replayed.lastBatchSeq
            expect(replayed.emulator.getBufferTailLines(24)).toContain('logged after checkpoint')
            throw new Error('fold failed')
          }
        })
      ).rejects.toThrow('fold failed')
      expect(offeredSeq).toBe(4)
      // The replay slot was released: an undisturbed detection still serializes checkpoint + log.
      const info = await reader.detectColdRestore(sessionId, {
        continueLogReplay: async () => false
      })
      expect(info?.snapshotAnsi).toContain('logged after checkpoint')
      expect(info?.pendingOutputSeq).toBe(4)
    })

    it('truncates alt-screen from scrollback.bin fallback', async () => {
      const scrollback = ['normal output\r\n', '\x1b[?1049h', 'vim content here'].join('')

      writeSessionWithScrollback(dir, 'tui-sess', makeMeta(), scrollback)

      const info = await reader.detectColdRestore('tui-sess')
      expect(info).not.toBeNull()
      expect(info!.snapshotAnsi).toContain('normal output')
      expect(info!.snapshotAnsi).not.toContain('vim content')
    })
  })

  describe('listRestorable', () => {
    it('returns decoded session ids for encoded on-disk directories', () => {
      const sessionId = 'repo-1::C:/Users/dev/feature'
      writeSessionWithScrollback(dir, sessionId, makeMeta(), 'data')

      expect(reader.listRestorable()).toEqual([sessionId])
    })

    it('does not enumerate quarantined bundle metadata as live sessions', () => {
      writeSessionWithScrollback(dir, 'alive', makeMeta(), 'data')
      const quarantined = join(dir, '.recovery-quarantine', 'owner', 'bundle')
      mkdirSync(quarantined, { recursive: true })
      writeFileSync(join(quarantined, 'meta.json'), JSON.stringify(makeMeta()))

      expect(reader.listRestorable()).toEqual(['alive'])
    })
  })
})
