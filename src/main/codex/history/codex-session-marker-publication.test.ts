import type * as Fs from 'node:fs/promises'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { grantDirAclAsync } from '../../windows/windows-directory-acl'
import { startCodexSessionBackfillInBackground as backfill } from './backfill/codex-session-backfill'
import {
  markCodexSessionBackfillMarkerPending as markPending,
  readCodexSessionBackfillBaseline
} from './backfill/codex-session-backfill-marker'

vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof Fs>()
  return {
    ...fs,
    readFile: vi.fn(fs.readFile),
    writeFile: vi.fn(fs.writeFile),
    rename: vi.fn(fs.rename)
  }
})
vi.mock(import('node:fs'), async (load) => {
  const fs = await load()
  return { ...fs, renameSync: vi.fn(fs.renameSync) }
})
vi.mock('../../windows/windows-directory-acl', () => ({ grantDirAclAsync: vi.fn() }))

const platform = process.platform
let root: string
let home: string
let state: string
let marker: string
let sessions: string
const date = ['2026', '01', '02'] as const
const debt = {
  version: 5,
  coverage: 'full',
  needsFullScan: true,
  scanCursor: ['2025', '12'],
  baselineScannedFiles: 1
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-marker-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', root)
  home = join(root, 'system')
  sessions = join(home, 'sessions')
  state = join(root, 'codex-session-backfill')
  mkdirSync(state)
  marker = join(state, 'backfill-complete.json')
  writeFileSync(marker, JSON.stringify({ ...debt, systemSessionsRoot: sessions }))
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.unstubAllEnvs()
  vi.resetAllMocks()
  rmSync(root, { recursive: true, force: true })
})
const launch = () => markPending(marker, sessions, [date])
const temps = () => readdirSync(state).filter((name) => name.endsWith('.tmp'))
const busy = () => Object.assign(new Error('busy'), { code: 'EBUSY' })

it('does not recreate a marker removed by a failed launch before completion reread', async () => {
  const result = await backfill(
    {
      canWriteCompletionMarker: () => {
        vi.mocked(renameSync).mockImplementationOnce(() => {
          throw new Error('disk full')
        })
        launch()
        return true
      }
    },
    home
  )
  expect(result).toBeNull()
  expect(existsSync(marker)).toBe(false)
})

it.each(['read', 'stage', 'repair', 'backoff', 'stop', 'permission'])(
  'vetoes stale completion during %s',
  async (phase) => {
    const paused = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const pause = () => {
      paused.resolve()
      return resume.promise
    }
    let stop = false
    let allowed = true
    if (phase === 'read') {
      vi.mocked(readFile)
        .mockResolvedValueOnce(readFileSync(marker, 'utf8'))
        .mockImplementationOnce(async () => {
          const bytes = readFileSync(marker, 'utf8')
          await pause()
          return bytes
        })
    } else if (phase === 'repair' || phase === 'backoff') {
      Object.defineProperty(process, 'platform', { value: 'win32' })
      if (phase === 'repair') {
        vi.mocked(writeFile).mockRejectedValueOnce(
          Object.assign(new Error('denied'), { code: 'EACCES' })
        )
        vi.mocked(grantDirAclAsync).mockImplementationOnce(pause)
      } else {
        vi.mocked(renameSync).mockImplementationOnce(() => {
          paused.resolve()
          throw busy()
        })
      }
    } else {
      vi.mocked(writeFile).mockImplementationOnce(async (path, data) => {
        await promises.writeFile(path, data)
        await pause()
      })
    }
    const task = backfill({ shouldStop: () => stop, canWriteCompletionMarker: () => allowed }, home)
    await paused.promise
    if (phase === 'stop') {
      stop = true
    } else if (phase === 'permission') {
      allowed = false
    } else {
      launch()
    }
    resume.resolve()
    const result = await task
    if (stop) {
      expect(result?.stopped).toBe(true)
    } else {
      expect(result).toBeNull()
    }
    expect(temps()).toEqual([])
    expect(JSON.parse(readFileSync(marker, 'utf8'))).toMatchObject(debt)
    if (!stop && allowed) {
      expect(await readCodexSessionBackfillBaseline(marker, sessions)).toMatchObject({
        pendingScanDates: [date],
        scanCursor: debt.scanCursor,
        needsScan: true
      })
    }
  }
)
