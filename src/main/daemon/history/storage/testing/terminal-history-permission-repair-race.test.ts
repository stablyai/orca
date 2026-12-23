import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HistoryManager } from '../history-manager'
import { getHistorySessionDirName } from '../history-paths'
import { repairTerminalHistoryPermissions } from '../terminal-history-permission-repair'
import { flushPendingSessionTreeRemovals } from '../terminal-history-session-tombstone'
import type { TerminalModes } from '../../../protocol/terminal-modes'
import type { TerminalSnapshot } from '../../../protocol/terminal-snapshot'

const { chmodGate } = vi.hoisted(() => {
  const gate: {
    targetPath: string | null
    entered: (() => void) | null
    release: Promise<void> | null
  } = {
    targetPath: null,
    entered: null,
    release: null
  }
  return { chmodGate: gate }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    default: actual,
    chmod: async (target: Parameters<typeof actual.chmod>[0], mode: number) => {
      if (chmodGate.targetPath && String(target) === chmodGate.targetPath) {
        chmodGate.targetPath = null
        chmodGate.entered?.()
        await chmodGate.release
      }
      return actual.chmod(target, mode)
    }
  }
})

const onPosix = it.skipIf(process.platform === 'win32')

const defaultModes: TerminalModes = {
  bracketedPaste: false,
  mouseTracking: false,
  applicationCursor: false,
  alternateScreen: false
}

function makeSnapshot(snapshotAnsi: string): TerminalSnapshot {
  return {
    snapshotAnsi,
    scrollbackAnsi: '',
    rehydrateSequences: '',
    cwd: '/tmp',
    modes: defaultModes,
    cols: 80,
    rows: 24,
    scrollbackLines: 0
  }
}

describe('terminal history permission repair recovery freeze race', () => {
  const createdDirs: string[] = []

  afterEach(async () => {
    chmodGate.targetPath = null
    chmodGate.entered = null
    chmodGate.release = null
    await flushPendingSessionTreeRemovals()
    for (const dir of createdDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  onPosix(
    'waits for an in-flight chmod before fingerprinting a recovery freeze and leaves remaining files untouched',
    async () => {
      const base = mkdtempSync(join(tmpdir(), 'history-perms-race-'))
      createdDirs.push(base)
      const sessionId = 'racing'
      const sessionDir = join(base, getHistorySessionDirName(sessionId))
      mkdirSync(sessionDir, { recursive: true })
      chmodSync(base, 0o755)
      chmodSync(sessionDir, 0o755)
      const checkpointPath = join(sessionDir, 'checkpoint.json')
      writeFileSync(checkpointPath, '{"scrollbackAnsi":"before"}')
      chmodSync(checkpointPath, 0o644)
      const outputLogPath = join(sessionDir, 'output.log')
      writeFileSync(outputLogPath, '')
      chmodSync(outputLogPath, 0o644)

      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      chmodGate.targetPath = sessionDir
      chmodGate.entered = () => entered.resolve()
      chmodGate.release = release.promise

      const writeErrors: Error[] = []
      const mgr = new HistoryManager(base, {
        onWriteError: (_id, error) => writeErrors.push(error)
      })
      try {
        const repairPromise = repairTerminalHistoryPermissions(base)
        await entered.promise

        const freezePromise = mgr.freezeForRecovery(sessionId)
        await Promise.resolve()
        await Promise.resolve()
        release.resolve()

        const [freeze] = await Promise.all([freezePromise, repairPromise])
        // Remaining files stay untouched while the freeze is held.
        expect(statSync(checkpointPath).mode & 0o777).toBe(0o644)
        expect(statSync(outputLogPath).mode & 0o777).toBe(0o644)
        mgr.registerWriter(sessionId, freeze)

        expect(writeErrors.map((error) => error.message)).toEqual([])
        expect(mgr.isSessionDisabled(sessionId)).toBe(false)
        await mgr.checkpoint(sessionId, makeSnapshot('after the race\r\n'))
        expect(readFileSync(checkpointPath, 'utf-8')).toContain('after the race')
      } finally {
        await mgr.dispose()
      }
    }
  )
})
