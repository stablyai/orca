import type * as Fs from 'node:fs/promises'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { grantDirAclAsync } from '../../windows/windows-directory-acl'
import { startCodexSessionBackfillInBackground as backfill } from './backfill/codex-session-backfill'
import {
  markCodexSessionBackfillMarkerPending as markPending,
  readCodexSessionBackfillBaseline
} from './backfill/codex-session-backfill-marker'
import { startCodexSessionIndexHealInBackground as heal } from './index/codex-session-index-heal'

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
  version: 4,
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

it('bounds admission conflicts without certifying a pass', async () => {
  vi.mocked(readFile).mockImplementation(async () => {
    const bytes = readFileSync(marker, 'utf8')
    launch()
    return bytes
  })
  expect(await backfill({}, home)).toBeNull()
  expect(readFile).toHaveBeenCalledTimes(3)
  expect(existsSync(join(state, 'audit.jsonl'))).toBe(false)
})

it('refuses an uncertain completion read but allows first-run absence', async () => {
  vi.mocked(readFile)
    .mockResolvedValueOnce(readFileSync(marker, 'utf8'))
    .mockRejectedValueOnce(busy())
  expect(await backfill({}, home)).toBeNull()
  expect(JSON.parse(readFileSync(marker, 'utf8'))).toMatchObject(debt)
  rmSync(marker)
  expect(await backfill({}, home)).toMatchObject({ stopped: false })
  expect(existsSync(marker)).toBe(true)
  await heal({}, home)
  expect(existsSync(join(root, 'codex-runtime-home'))).toBe(false)
})

it('merges launch debt recorded before the completion snapshot', async () => {
  const beforeRead = vi
    .fn(() => true)
    .mockImplementationOnce(() => {
      launch()
      return true
    })
  await backfill({ canWriteCompletionMarker: beforeRead }, home)
  expect(JSON.parse(readFileSync(marker, 'utf8'))).toMatchObject({
    needsFullScan: true,
    scanCursor: debt.scanCursor,
    pendingScanDates: [date],
    summary: { stopped: false }
  })
})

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
        await (await vi.importActual<typeof Fs>('node:fs/promises')).writeFile(path, data)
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

it.each(['empty', 'unsupported', 'completed'])(
  'joins the %s heal until marker rename settles',
  async (branch) => {
    const target = join(
      sessions,
      'rollout-2025-01-01T10-00-00-0199a1b2-c3d4-7e5f-8a9b-000000000000.jsonl'
    )
    const audit =
      branch === 'empty'
        ? ''
        : `${JSON.stringify({ action: 'hardlink', target, recordId: 'id' })}\n`
    writeFileSync(join(state, 'audit.jsonl'), audit)
    const paused = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    vi.mocked(rename).mockImplementationOnce(async (from, to) => {
      paused.resolve()
      await resume.promise
      renameSync(from, to)
    })
    const task = heal(
      {
        readIndexedThreads: async () => ({ kind: 'missing' }),
        isInternalSourceRollout: async () => false,
        buildInvocation: (_, timeoutMs) => ({
          command: 'codex',
          args: [],
          cliPath: null,
          timeoutMs
        }),
        runSession: async (_, body) => {
          if (branch === 'unsupported') {
            throw Object.assign(new Error('unsupported'), {
              name: 'CodexAppServerUnsupportedError'
            })
          }
          await body({ request: async () => undefined, notify: () => undefined })
        }
      },
      home
    )
    await paused.promise
    const joined = heal({}, home)
    resume.resolve()
    expect(joined).toBe(task)
    expect((await task)?.outcome).toBe(branch === 'unsupported' ? 'unsupported' : 'completed')
    const saved = JSON.parse(readFileSync(join(state, 'index-heal-complete.json'), 'utf8'))
    expect(saved.auditBytes).toBe(Buffer.byteLength(audit))
    if (branch === 'unsupported') {
      expect(saved.unsupportedAt).toBeTypeOf('number')
    }
    if (branch === 'completed') {
      expect(saved.healedThreads).toBe(1)
    }
  }
)

it('leaves a failed heal publication retryable and removes its temp', async () => {
  vi.mocked(rename).mockRejectedValueOnce(new Error('disk full'))
  expect((await heal({}, home))?.outcome).toBe('completed')
  expect(temps()).toEqual([])
  expect(existsSync(join(state, 'index-heal-complete.json'))).toBe(false)
})
