import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  findTrustedCodexSessionResume,
  resolveCodexSessionResumeProvenance,
  resolveTrustedCodexSessionResumeHome
} from './codex-session-resume-home'
import { realpath } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return { ...fs, realpath: vi.fn(fs.realpath) }
})

const tempRoots: string[] = []

const withoutHomeRanking = {
  getSelectedAccountCodexHome: (): string | null => null,
  systemCodexHomePath: null,
  sharedRuntimeCodexHomePath: null
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('resolveTrustedCodexSessionResumeHome', () => {
  it('trusts a canonical rollout under a junction-backed home and rejects a dated directory escape', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-codex-junction-')))
    tempRoots.push(root)
    const physicalHome = join(root, 'physical-home')
    const homePath = join(root, '.codex')
    const rollout = join('2026', '12', '04', 'rollout-a.jsonl')
    const physicalSessions = join(root, 'CodexHistory')
    const physicalPath = join(physicalSessions, rollout)
    mkdirSync(join(physicalPath, '..'), { recursive: true })
    writeFileSync(physicalPath, '{}\n')
    mkdirSync(physicalHome)
    symlinkSync(physicalSessions, join(physicalHome, 'sessions'), 'junction')
    symlinkSync(physicalHome, homePath, 'junction')
    const outside = join(root, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'rollout-a.jsonl'), '{}\n')
    symlinkSync(outside, join(physicalSessions, '2026', '12', '05'), 'junction')
    const wslHome = String.raw`\\wsl$\OrcaFixture\home\fixture\.codex`
    vi.mocked(realpath).mockClear()

    const find = (transcriptPath: string) =>
      findTrustedCodexSessionResume({
        sessionId: 'session-a',
        transcriptPath,
        trustedCodexHomes: [wslHome, homePath],
        ...withoutHomeRanking
      })
    const canonicalRollout = process.platform === 'win32' ? `\\\\?\\${physicalPath}` : physicalPath
    await expect(find(canonicalRollout)).resolves.toEqual({
      homePath,
      transcriptPath: join(homePath, 'sessions', rollout)
    })
    const escape = join(homePath, 'sessions', '2026', '12', '05', 'rollout-a.jsonl')
    await expect(find(escape)).resolves.toBeNull()
    const forkHome = (transcriptPath: string) =>
      resolveTrustedCodexSessionResumeHome({
        transcriptPath,
        trustedCodexHomes: [wslHome, homePath]
      })
    await expect(forkHome(canonicalRollout)).resolves.toBe(homePath)
    await expect(forkHome(escape)).resolves.toBeNull()
    expect(realpath).not.toHaveBeenCalledWith(join(wslHome, 'sessions'))
  })

  it('prefers the selected-account home over list order on canonical junction fallback', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-codex-junction-rank-')))
    tempRoots.push(root)
    const physicalSessions = join(root, 'shared-sessions')
    const rollout = join('2026', '12', '04', 'rollout-a.jsonl')
    const physicalPath = join(physicalSessions, rollout)
    mkdirSync(join(physicalPath, '..'), { recursive: true })
    writeFileSync(physicalPath, '{}\n')
    const systemHome = join(root, 'system-home')
    const selectedHome = join(root, 'selected-home')
    mkdirSync(systemHome)
    mkdirSync(selectedHome)
    symlinkSync(physicalSessions, join(systemHome, 'sessions'), 'junction')
    symlinkSync(physicalSessions, join(selectedHome, 'sessions'), 'junction')

    await expect(
      findTrustedCodexSessionResume({
        sessionId: 'session-a',
        transcriptPath: process.platform === 'win32' ? `\\\\?\\${physicalPath}` : physicalPath,
        trustedCodexHomes: [systemHome, selectedHome],
        getSelectedAccountCodexHome: () => selectedHome,
        systemCodexHomePath: systemHome,
        sharedRuntimeCodexHomePath: null
      })
    ).resolves.toEqual({
      homePath: selectedHome,
      transcriptPath: join(selectedHome, 'sessions', rollout)
    })
  })

  it('rejects unsafe or unrelated Windows namespace paths before probing files', async () => {
    const fileIsRegular = vi.fn((): boolean => true)
    const trustedCodexHomes = ['C:\\Users\\Example\\.codex']
    const rejectedPaths = [
      '\\\\?\\D:\\Users\\Example\\.codex\\sessions\\2026\\07\\20\\rollout-a.jsonl',
      '\\\\?\\GLOBALROOT\\Device\\HarddiskVolumeShadowCopy1\\sessions\\2026\\07\\20\\rollout-a.jsonl',
      '\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\sessions\\2026\\07\\20\\rollout-a.jsonl',
      '\\\\.\\C:\\Users\\Example\\.codex\\sessions\\2026\\07\\20\\rollout-a.jsonl',
      '\\\\?\\C:\\Users\\Example\\.codex\\sessions\\2026\\07\\20\\rollout-a:stream.jsonl',
      '\\\\?\\C:\\Users\\Example\\.codex\\sessions\\2026\\07\\20\\..\\rollout-a.jsonl'
    ]

    for (const transcriptPath of rejectedPaths) {
      expect(
        await resolveTrustedCodexSessionResumeHome({
          transcriptPath,
          trustedCodexHomes,
          fileIsRegular
        })
      ).toBeNull()
    }
    expect(fileIsRegular).not.toHaveBeenCalled()
  })

  // Comparison normalization must not change paths used for file access.

  it('rejects paths outside trusted homes or outside the rollout layout', async () => {
    const fileIsRegular = vi.fn((): boolean => true)
    expect(
      await resolveTrustedCodexSessionResumeHome({
        transcriptPath: '/tmp/sessions/2026/07/20/rollout-a.jsonl',
        trustedCodexHomes: ['/Users/example/.codex'],
        fileIsRegular
      })
    ).toBeNull()
    expect(
      await resolveTrustedCodexSessionResumeHome({
        transcriptPath: '/Users/example/.codex/sessions/index.jsonl',
        trustedCodexHomes: ['/Users/example/.codex'],
        fileIsRegular
      })
    ).toBeNull()
    expect(
      await resolveTrustedCodexSessionResumeHome({
        transcriptPath:
          '/Users/example/.codex/sessions/2026/07/20/rollout-a/../../../../outside.jsonl',
        trustedCodexHomes: ['/Users/example/.codex'],
        fileIsRegular
      })
    ).toBeNull()
    expect(fileIsRegular).not.toHaveBeenCalled()
  })

  it('requires the transcript provenance to name a regular rollout file', async () => {
    const homePath = mkdtempSync(join(tmpdir(), 'orca-codex-resume-home-'))
    tempRoots.push(homePath)
    const rolloutDirectory = join(homePath, 'sessions', '2026', '07', '20', 'rollout-a.jsonl')
    mkdirSync(rolloutDirectory, { recursive: true })

    expect(
      await resolveTrustedCodexSessionResumeHome({
        transcriptPath: rolloutDirectory,
        trustedCodexHomes: [homePath]
      })
    ).toBeNull()

    const rolloutFile = join(homePath, 'sessions', '2026', '07', '20', 'rollout-b.jsonl')
    writeFileSync(rolloutFile, '{}\n')
    expect(
      await resolveTrustedCodexSessionResumeHome({
        transcriptPath: rolloutFile,
        trustedCodexHomes: [homePath]
      })
    ).toBe(homePath)
  })

  it('follows Codex when a persisted plain rollout was compressed in place', async () => {
    const homePath = mkdtempSync(join(tmpdir(), 'orca-codex-resume-home-'))
    tempRoots.push(homePath)
    const plainPath = join(
      homePath,
      'sessions',
      '2026',
      '07',
      '20',
      'rollout-2026-07-20T12-00-00-session.jsonl'
    )
    const compressedPath = `${plainPath}.zst`
    mkdirSync(join(plainPath, '..'), { recursive: true })
    writeFileSync(compressedPath, 'compressed-rollout')

    await expect(
      findTrustedCodexSessionResume({
        sessionId: 'session-a',
        transcriptPath: plainPath,
        trustedCodexHomes: [homePath],
        ...withoutHomeRanking
      })
    ).resolves.toEqual({ homePath, transcriptPath: compressedPath })

    writeFileSync(plainPath, 'active-rollout')
    await expect(
      findTrustedCodexSessionResume({
        sessionId: 'session-a',
        transcriptPath: compressedPath,
        trustedCodexHomes: [homePath],
        ...withoutHomeRanking
      })
    ).resolves.toEqual({ homePath, transcriptPath: plainPath })
  })

  it('finds compressed rollouts for legacy records without transcript provenance', async () => {
    const homePath = mkdtempSync(join(tmpdir(), 'orca-codex-resume-home-'))
    tempRoots.push(homePath)
    const sessionId = '019f81b9-19a9-7651-a8d1-352d9420bd11'
    const compressedPath = join(
      homePath,
      'sessions',
      '2026',
      '07',
      '20',
      `rollout-2026-07-20T12-00-00-${sessionId}.jsonl.zst`
    )
    mkdirSync(join(compressedPath, '..'), { recursive: true })
    writeFileSync(compressedPath, 'compressed-rollout')

    await expect(
      findTrustedCodexSessionResume({
        sessionId,
        transcriptPath: undefined,
        trustedCodexHomes: [homePath],
        ...withoutHomeRanking
      })
    ).resolves.toEqual({ homePath, transcriptPath: compressedPath })
  })

  it('does not replace rejected transcript provenance with a same-id rollout from another home', async () => {
    const sessionId = '019f81b9-19a9-7651-a8d1-352d9420bd11'
    const listSessionFiles = vi.fn((): AsyncIterable<string> => {
      throw new Error('must not scan')
    })

    await expect(
      findTrustedCodexSessionResume({
        sessionId,
        transcriptPath: `/managed/origin/home/sessions/2026/07/20/rollout-${sessionId}.jsonl`,
        trustedCodexHomes: ['/managed/origin/home', '/managed/other/home'],
        ...withoutHomeRanking,
        fileIsRegular: () => false,
        listSessionFiles
      })
    ).resolves.toBeNull()
    expect(listSessionFiles).not.toHaveBeenCalled()
  })
})

describe('resolveCodexSessionResumeProvenance', () => {
  function writeRollout(sessionId: string): { homePath: string; rolloutPath: string } {
    const homePath = mkdtempSync(join(tmpdir(), 'orca-codex-resume-provenance-'))
    tempRoots.push(homePath)
    const rolloutPath = join(
      homePath,
      'sessions',
      '2026',
      '07',
      '20',
      `rollout-2026-07-20T12-00-00-${sessionId}.jsonl`
    )
    mkdirSync(join(rolloutPath, '..'), { recursive: true })
    writeFileSync(rolloutPath, 'rollout')
    return { homePath, rolloutPath }
  }

  it('starts fresh for a rollout file that really exists under a home Orca no longer trusts', async () => {
    const sessionId = '019f81b9-19a9-7651-a8d1-352d9420bd11'
    const removed = writeRollout(sessionId)
    const trusted = mkdtempSync(join(tmpdir(), 'orca-codex-resume-provenance-'))
    tempRoots.push(trusted)

    await expect(
      resolveCodexSessionResumeProvenance({
        sessionId,
        transcriptPath: removed.rolloutPath,
        trustedCodexHomes: [trusted],
        ...withoutHomeRanking
      })
    ).resolves.toEqual({ outcome: 'fresh', claimedCodexProvenance: true })
  })

  it('keeps literal backslashes in POSIX transcript paths when checking rollout provenance', async () => {
    const sessionId = '019f81b9-19a9-7651-a8d1-352d9420bd11'
    const trusted = ['/Users/example/.codex']

    await expect(
      resolveCodexSessionResumeProvenance({
        sessionId,
        transcriptPath: '/tmp/other-agent/sessions\\2026\\07\\20\\rollout-note.jsonl',
        trustedCodexHomes: trusted,
        fileIsRegular: () => false,
        ...withoutHomeRanking
      })
    ).resolves.toEqual({ outcome: 'fresh', claimedCodexProvenance: false })

    await expect(
      resolveCodexSessionResumeProvenance({
        sessionId,
        transcriptPath: '/removed/.codex/sessions/2026/07/20/rollout-foo\\bar.jsonl',
        trustedCodexHomes: trusted,
        fileIsRegular: () => false,
        ...withoutHomeRanking
      })
    ).resolves.toEqual({ outcome: 'fresh', claimedCodexProvenance: true })

    await expect(
      resolveCodexSessionResumeProvenance({
        sessionId,
        transcriptPath: 'C:\\removed\\.codex\\sessions\\2026\\07\\20\\rollout-win.jsonl',
        trustedCodexHomes: trusted,
        fileIsRegular: () => false,
        ...withoutHomeRanking
      })
    ).resolves.toEqual({ outcome: 'fresh', claimedCodexProvenance: true })
  })
})
