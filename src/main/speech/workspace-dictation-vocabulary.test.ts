import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getDefaultVoiceSettings,
  getDefaultWorkspaceSession
} from '#shared/orca-profiles/constants'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { Repo } from '#shared/repository/repo-types'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import { composeWorktreeId } from '#shared/worktree/id'
import { createDictationDictionary } from '#shared/speech/dictation/dictation-term-spelling'
import { partialRuntimeStore } from '../runtime/construction/test-context/runtime-store-partial-fixture'
import {
  clearWorkspaceDictationVocabularyCache,
  resolveBuiltInDictationTerms,
  resolveExternalDictationVocabulary
} from './workspace-dictation-vocabulary-service'
import {
  readVerifiedWorktreeTextFile,
  scanWorkspaceSymbols,
  type WorkspaceScannerFsOps
} from './workspace-symbol-scanner'

const tempDirs: string[] = []

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeRepo(overrides: Partial<Repo> & { id: string; path: string }): Repo {
  return {
    displayName: overrides.id,
    badgeColor: '#000000',
    addedAt: 1,
    ...overrides
  }
}

afterEach(async () => {
  clearWorkspaceDictationVocabularyCache()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('scanWorkspaceSymbols', () => {
  it('prioritizes open files over workspace files and excludes secrets, binaries, and ignored directories', async () => {
    const worktree = await createTempDir('orca-vocab-scan-')
    await mkdir(join(worktree, 'src'), { recursive: true })
    await mkdir(join(worktree, 'node_modules', 'pkg'), { recursive: true })
    await writeFile(join(worktree, 'src', 'open.ts'), 'export const PitchLimit = 10\n')
    await writeFile(
      join(worktree, 'src', 'other.ts'),
      'export const pitch_limit = 20\nexport const WorkspaceWorker = 1\n'
    )
    await writeFile(
      join(worktree, '.env'),
      `SECRET_ENV_SYMBOL=${['sk', 'proj', '1234567890abcdef1234567890'].join('-')}\n`
    )
    await writeFile(join(worktree, 'server.pem'), 'PemPrivateSymbol\n')
    await writeFile(join(worktree, 'tls.key'), 'KeyPrivateSymbol\n')
    await writeFile(join(worktree, 'app_secret.ts'), 'export const HiddenSecretSymbol = 1\n')
    await writeFile(join(worktree, 'auth.json'), '{"AuthJsonSymbol": true}\n')
    await writeFile(
      join(worktree, 'node_modules', 'pkg', 'index.ts'),
      'export const VendorPkgSymbol = 1\n'
    )
    await writeFile(
      join(worktree, 'src', 'binary.dat'),
      Buffer.from([0x00, 0x01, ...Buffer.from('BinaryFileSymbol')])
    )

    const candidates = await scanWorkspaceSymbols({
      worktreePath: worktree,
      openFiles: [{ filePath: join(worktree, 'src', 'open.ts'), active: true }]
    })

    const byTerm = new Map(candidates.map((candidate) => [candidate.term, candidate.score]))
    expect(byTerm.get('PitchLimit')).toBeGreaterThan(byTerm.get('pitch_limit') ?? 0)
    expect(byTerm.has('WorkspaceWorker')).toBe(true)
    for (const forbidden of [
      'SECRET_ENV_SYMBOL',
      'PemPrivateSymbol',
      'KeyPrivateSymbol',
      'HiddenSecretSymbol',
      'AuthJsonSymbol',
      'VendorPkgSymbol',
      'BinaryFileSymbol'
    ]) {
      expect(byTerm.has(forbidden), `expected "${forbidden}" to be excluded`).toBe(false)
    }
  })

  it.skipIf(process.platform === 'win32')(
    'rejects symlinks escaping the worktree root for both directory traversal and open files',
    async () => {
      const worktree = await createTempDir('orca-vocab-wt-')
      const outside = await createTempDir('orca-vocab-outside-')
      const outsideFile = join(outside, 'leak.ts')
      await writeFile(outsideFile, 'export const OutsideEscapedSymbol = 1\n')
      await writeFile(join(worktree, 'inside.ts'), 'export const InsideSafeSymbol = 1\n')
      const escapeLink = join(worktree, 'escape.ts')
      await symlink(outsideFile, escapeLink)

      const candidates = await scanWorkspaceSymbols({
        worktreePath: worktree,
        openFiles: [{ filePath: escapeLink, active: true }]
      })
      const terms = candidates.map((candidate) => candidate.term)
      expect(terms).toContain('InsideSafeSymbol')
      expect(terms).not.toContain('OutsideEscapedSymbol')

      // Root-bound verification accepts real contained files and rejects symlinked leaves/escapes.
      const realWorktree = await realpath(worktree)
      const insideFile = join(realWorktree, 'inside.ts')
      expect(await readVerifiedWorktreeTextFile(realWorktree, insideFile, 4096)).toContain(
        'InsideSafeSymbol'
      )
      expect(await readVerifiedWorktreeTextFile(realWorktree, escapeLink, 4096)).toBeNull()
      expect(await readVerifiedWorktreeTextFile(realWorktree, outsideFile, 4096)).toBeNull()
    }
  )

  it.skipIf(process.platform === 'win32')(
    'rejects a directory component swapped to an outside symlink before file lstat or restored after open (CWE-367)',
    async () => {
      const worktree = await createTempDir('orca-vocab-dirswap-wt-')
      const outside = await createTempDir('orca-vocab-dirswap-out-')
      const realWorktree = await realpath(worktree)
      const realOutside = await realpath(outside)
      const subDir = join(realWorktree, 'nested')
      const backupDir = join(realWorktree, 'nested-backup')
      await mkdir(subDir, { recursive: true })
      await writeFile(join(subDir, 'mod.ts'), 'export const SafeInnerSymbol = 1\n')
      await writeFile(join(realOutside, 'mod.ts'), 'export const EscapedDirSwapSymbol = 1\n')
      const targetFile = join(subDir, 'mod.ts')

      // Case 1: Swap directory to outside symlink AFTER parent lstat and BEFORE leaf lstat/open.
      let swappedBeforeLeaf = false
      const swapBeforeLeafOps: WorkspaceScannerFsOps = {
        lstat: async (filePath) => {
          if (!swappedBeforeLeaf && filePath === targetFile) {
            swappedBeforeLeaf = true
            await rename(subDir, backupDir)
            await symlink(realOutside, subDir)
          }
          return lstat(filePath)
        },
        open: (filePath, flags) => open(filePath, flags),
        realpath: (filePath) => realpath(filePath)
      }
      expect(
        await readVerifiedWorktreeTextFile(realWorktree, targetFile, 4096, {
          fsOps: swapBeforeLeafOps
        })
      ).toBeNull()
      expect(swappedBeforeLeaf).toBe(true)

      // Restore directory for Case 2.
      await unlink(subDir)
      await rename(backupDir, subDir)

      // Case 2: Swap directory before leaf lstat AND restore the real directory immediately after open.
      let swappedAndRestored = false
      const swapAndRestoreOps: WorkspaceScannerFsOps = {
        lstat: async (filePath) => {
          if (!swappedAndRestored && filePath === targetFile) {
            swappedAndRestored = true
            await rename(subDir, backupDir)
            await symlink(realOutside, subDir)
          }
          return lstat(filePath)
        },
        open: async (filePath, flags) => {
          const handle = await open(filePath, flags)
          if (swappedAndRestored && filePath === targetFile) {
            await unlink(subDir)
            await rename(backupDir, subDir)
          }
          return handle
        },
        realpath: (filePath) => realpath(filePath)
      }
      expect(
        await readVerifiedWorktreeTextFile(realWorktree, targetFile, 4096, {
          fsOps: swapAndRestoreOps
        })
      ).toBeNull()
      expect(swappedAndRestored).toBe(true)

      // Case 3: Repeated directory swap across separate pathname checks (CWE-22):
      // swap to outside symlink for pre-lstat/open, restore immediately after open (before any
      // post-open check), swap back if a post-open leaf lstat runs, and restore before realpath.
      // Only a handle-bound check rejects the opened outside file.
      let leafLstatCalls = 0
      let repeatedSwaps = 0
      let subDirIsSymlink = false
      const repeatedSwapOps: WorkspaceScannerFsOps = {
        lstat: async (filePath) => {
          if (filePath === targetFile) {
            leafLstatCalls += 1
            if ((leafLstatCalls === 1 || leafLstatCalls === 2) && !subDirIsSymlink) {
              repeatedSwaps += 1
              subDirIsSymlink = true
              await rename(subDir, backupDir)
              await symlink(realOutside, subDir)
            }
          }
          return lstat(filePath)
        },
        open: async (filePath, flags) => {
          const handle = await open(filePath, flags)
          if (filePath === targetFile && subDirIsSymlink) {
            subDirIsSymlink = false
            await unlink(subDir)
            await rename(backupDir, subDir)
          }
          return handle
        },
        realpath: async (filePath) => {
          if (filePath === targetFile && subDirIsSymlink) {
            subDirIsSymlink = false
            await unlink(subDir)
            await rename(backupDir, subDir)
          }
          return realpath(filePath)
        }
      }
      expect(
        await readVerifiedWorktreeTextFile(realWorktree, targetFile, 4096, {
          fsOps: repeatedSwapOps
        })
      ).toBeNull()
      expect(repeatedSwaps).toBeGreaterThanOrEqual(1)
      expect(subDirIsSymlink).toBe(false)

      // Legitimate nested file still reads cleanly via kernel fd-bound containment when unswapped.
      expect(await readVerifiedWorktreeTextFile(realWorktree, targetFile, 4096)).toContain(
        'SafeInnerSymbol'
      )

      // Fail closed when fd-bound canonical path verification is unavailable (e.g. unsupported OS).
      const unavailableVerifierOps: WorkspaceScannerFsOps = {
        lstat: (filePath) => lstat(filePath),
        open: (filePath, flags) => open(filePath, flags),
        realpath: (filePath) => realpath(filePath),
        resolveHandlePaths: async (handles) => handles.map(() => null)
      }
      expect(
        await readVerifiedWorktreeTextFile(realWorktree, targetFile, 4096, {
          fsOps: unavailableVerifierOps
        })
      ).toBeNull()
    }
  )

  it('bounds file count and bytes read per file', async () => {
    const worktree = await createTempDir('orca-vocab-bounded-')
    await mkdir(join(worktree, 'src'), { recursive: true })
    const bigPadding = ' '.repeat(70 * 1024)
    await writeFile(
      join(worktree, 'src', 'huge.ts'),
      `export const HeadWithinBudgetSymbol = 1\n${bigPadding}\nexport const TailPastByteCapSymbol = 2\n`
    )
    const baseMs = Date.UTC(2026, 0, 1, 0, 0, 0)
    for (let index = 0; index < 55; index += 1) {
      const file = join(worktree, 'src', `mod_${String(index).padStart(2, '0')}.ts`)
      await writeFile(file, `export const BoundedFileSymbol${index} = ${index}\n`)
      const time = new Date(baseMs - (60 - index) * 1000)
      await utimes(file, time, time)
    }

    const candidates = await scanWorkspaceSymbols({
      worktreePath: worktree,
      openFiles: [{ filePath: join(worktree, 'src', 'huge.ts'), active: true }],
      maxFiles: 10
    })
    const terms = new Set(candidates.map((candidate) => candidate.term))
    expect(terms.has('HeadWithinBudgetSymbol')).toBe(true)
    expect(terms.has('TailPastByteCapSymbol')).toBe(false)
    const boundedCount = [...terms].filter((term) => term.startsWith('BoundedFileSymbol')).length
    expect(boundedCount).toBeLessThanOrEqual(9)
  })

  it('counts each pending disk open file once so unsaved open-file drafts are not skipped at maxFiles', async () => {
    const worktree = await createTempDir('orca-vocab-open-budget-')
    await mkdir(join(worktree, 'src'), { recursive: true })
    const diskOpenFile = join(worktree, 'src', 'disk_open.ts')
    const draftOpenFile = join(worktree, 'src', 'router.ts')
    const extraWorkspaceFile = join(worktree, 'src', 'extra.ts')
    await writeFile(diskOpenFile, 'export const DiskOpenSymbol = 1\n')
    await writeFile(draftOpenFile, 'export const SavedRouter = 1\n')
    await writeFile(extraWorkspaceFile, 'export const ExtraSkippedSymbol = 1\n')

    const candidates = await scanWorkspaceSymbols({
      worktreePath: worktree,
      maxFiles: 2,
      openFiles: [
        { filePath: diskOpenFile, active: true },
        { filePath: draftOpenFile, dirtyDraftContent: 'export const UnsavedRouter = 2\n' }
      ]
    })
    const terms = candidates.map((candidate) => candidate.term)
    expect(terms).toContain('DiskOpenSymbol')
    expect(terms).toContain('UnsavedRouter')
    expect(terms).not.toContain('SavedRouter')
    expect(terms).not.toContain('ExtraSkippedSymbol')
  })

  it('uses handle-bound verification on win32 instead of failing closed on every saved file, while failing closed on unsupported platforms', async () => {
    const worktree = await createTempDir('orca-vocab-win32-dispatch-')
    await mkdir(join(worktree, 'src'), { recursive: true })
    const realWorktree = await realpath(worktree)
    const targetFile = join(realWorktree, 'src', 'win_saved.ts')
    await writeFile(targetFile, 'export const WindowsSavedSymbol = 1\n')

    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('freebsd')
    try {
      expect(await readVerifiedWorktreeTextFile(realWorktree, targetFile, 4096)).toBeNull()
    } finally {
      platformSpy.mockRestore()
    }

    const winSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    try {
      const { createFakeWindowsSecurity } =
        await import('#shared/secure-storage/windows-security-addon.test-fixture')
      const { resetWindowsSecurityLoadForTests, setWindowsSecurityForTests } =
        await import('#shared/secure-storage/windows-security-addon')
      const fake = createFakeWindowsSecurity()
      setWindowsSecurityForTests(fake)
      try {
        expect(await readVerifiedWorktreeTextFile(realWorktree, targetFile, 4096)).toContain(
          'WindowsSavedSymbol'
        )
      } finally {
        resetWindowsSecurityLoadForTests()
      }
    } finally {
      winSpy.mockRestore()
    }
  })
})

describe('resolveExternalDictationVocabulary', () => {
  it('fails closed when per-repository dictationVocabularySharing is unset or false', async () => {
    const worktreePath = await createTempDir('orca-vocab-private-')
    await writeFile(join(worktreePath, 'pitch.ts'), 'export const PitchLimit = 42\n')
    const repo = makeRepo({
      id: 'repo-private',
      path: worktreePath,
      dictationTerms: [{ term: 'PrivateManualTerm', heardAs: 'private manual' }]
    })
    const worktreeId = composeWorktreeId(repo.id, worktreePath)
    const store = partialRuntimeStore({
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getRepos: () => [repo],
      getWorkspaceSession: () => ({ ...getDefaultWorkspaceSession(), activeWorktreeId: worktreeId })
    })

    const snapshot = await resolveExternalDictationVocabulary({
      store,
      worktreeId,
      worktreePath,
      now: 1_700_000_000_000
    })

    expect(snapshot.schemaVersion).toBe(1)
    expect(snapshot.shared).toBe(false)
    expect(snapshot.worktreeId).toBe(worktreeId)
    expect(snapshot.repoId).toBe(repo.id)
    expect(snapshot.entries).toEqual([])
    expect(Date.parse(snapshot.expiresAt)).toBeGreaterThan(Date.parse(snapshot.generatedAt))
    expect(snapshot.revision.length).toBeGreaterThanOrEqual(8)
  })

  it('returns sanitized terms, spoken aliases, revision, and TTL when opted in even with speech engine disabled', async () => {
    const wtA = await createTempDir('orca-vocab-a-')
    const wtB = await createTempDir('orca-vocab-b-')
    await writeFile(
      join(wtA, 'index.ts'),
      'export const PitchLimit = 1\nexport const HTTPServer = 2\n'
    )
    await writeFile(join(wtB, 'index.ts'), 'export const pitch_limit = 1\n')

    const repoA = makeRepo({
      id: 'repo-a',
      path: wtA,
      dictationVocabularySharing: true,
      dictationTerms: [{ term: 'CustomAlias', heardAs: 'custom alias' }]
    })
    const repoB = makeRepo({
      id: 'repo-b',
      path: wtB,
      dictationVocabularySharing: true
    })
    const worktreeIdA = composeWorktreeId(repoA.id, wtA)
    const worktreeIdB = composeWorktreeId(repoB.id, wtB)

    const store = partialRuntimeStore({
      getSettings: () => ({ voice: { ...getDefaultVoiceSettings(), enabled: false } }),
      getRepo: (id) => (id === repoA.id ? repoA : id === repoB.id ? repoB : undefined),
      getRepos: () => [repoA, repoB]
    })

    const snapA = await resolveExternalDictationVocabulary({
      store,
      worktreeId: worktreeIdA,
      worktreePath: wtA,
      conversationTexts: ['Discuss `AudioRouter` handling in this branch.'],
      now: 1_700_000_000_000
    })
    const snapB = await resolveExternalDictationVocabulary({
      store,
      worktreeId: worktreeIdB,
      worktreePath: wtB,
      now: 1_700_000_000_000
    })

    expect(snapA.shared).toBe(true)
    expect(snapA.schemaVersion).toBe(1)
    expect(Date.parse(snapA.expiresAt)).toBeGreaterThan(Date.parse(snapA.generatedAt))
    expect(snapA.entries).toEqual(
      expect.arrayContaining([
        { term: 'CustomAlias', aliases: ['custom alias'], source: 'manual' },
        { term: 'PitchLimit', aliases: ['pitch limit'], source: 'workspace' },
        { term: 'HTTPServer', aliases: ['http server'], source: 'workspace' },
        { term: 'AudioRouter', aliases: ['audio router'], source: 'workspace' }
      ])
    )
    // Never leaks file paths or raw conversation prose.
    const serialized = JSON.stringify(snapA.entries)
    expect(serialized).not.toContain('index.ts')
    expect(serialized).not.toContain('Discuss')

    expect(snapB.shared).toBe(true)
    expect(snapB.entries).toEqual([
      { term: 'pitch_limit', aliases: ['pitch limit'], source: 'workspace' }
    ])
    expect(snapB.revision).not.toBe(snapA.revision)
  })
})

describe('resolveBuiltInDictationTerms', () => {
  it('refreshes symbols across worktree switches, respects manual override priority, and honors toggle', async () => {
    const wtA = await createTempDir('orca-builtin-a-')
    const wtB = await createTempDir('orca-builtin-b-')
    await writeFile(join(wtA, 'main.ts'), 'export const PitchLimit = 10\n')
    await writeFile(join(wtB, 'main.ts'), 'export const pitch_limit = 20\n')
    const repoA = makeRepo({ id: 'repo-a', path: wtA })
    const repoB = makeRepo({ id: 'repo-b', path: wtB })

    let workspaceVocabEnabled = true
    const store = partialRuntimeStore({
      getSettings: () => ({
        voice: {
          ...getDefaultVoiceSettings(),
          enabled: true,
          dictationWorkspaceVocabulary: workspaceVocabEnabled,
          dictationTerms: [{ term: 'Orca', heardAs: 'orka' }]
        }
      }),
      getRepo: (id) => (id === repoA.id ? repoA : id === repoB.id ? repoB : undefined)
    })

    const termsA = await resolveBuiltInDictationTerms(store, {
      worktreeId: composeWorktreeId(repoA.id, wtA),
      worktreePath: wtA
    })
    const termsB = await resolveBuiltInDictationTerms(store, {
      worktreeId: composeWorktreeId(repoB.id, wtB),
      worktreePath: wtB
    })

    expect(createDictationDictionary(termsA)?.('check pitch limit in orka')).toBe(
      'check PitchLimit in Orca'
    )
    expect(createDictationDictionary(termsB)?.('check pitch limit in orka')).toBe(
      'check pitch_limit in Orca'
    )

    workspaceVocabEnabled = false
    const disabledTerms = await resolveBuiltInDictationTerms(store, {
      worktreeId: composeWorktreeId(repoA.id, wtA),
      worktreePath: wtA
    })
    expect(createDictationDictionary(disabledTerms)?.('check pitch limit in orka')).toBe(
      'check pitch limit in Orca'
    )
  })

  it('retains the active open file when more than 20 files are open in the session', async () => {
    const worktreePath = await createTempDir('orca-active-cap-')
    const repo = makeRepo({ id: 'repo-cap', path: worktreePath, dictationVocabularySharing: true })
    const worktreeId = composeWorktreeId(repo.id, worktreePath)
    const openFiles: PersistedOpenFile[] = []
    for (let index = 0; index < 21; index += 1) {
      const filePath = join(worktreePath, `file_${index}.ts`)
      await writeFile(filePath, `export const IdleFileSym${index} = ${index}\n`)
      openFiles.push({
        filePath,
        relativePath: `file_${index}.ts`,
        worktreeId,
        language: 'typescript',
        ...(index === 20
          ? { dirtyDraftContent: 'export const ActiveTwentyFirstSymbol = 99\n' }
          : {})
      })
    }
    const activeFilePath = openFiles[20]!.filePath
    const store = partialRuntimeStore({
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getWorkspaceSession: () => ({
        ...getDefaultWorkspaceSession(),
        activeWorktreeId: worktreeId,
        openFilesByWorktree: { [worktreeId]: openFiles },
        activeFileIdByWorktree: { [worktreeId]: activeFilePath }
      })
    })

    const snapshot = await resolveExternalDictationVocabulary({
      store,
      worktreeId,
      worktreePath,
      limit: 50
    })
    expect(snapshot.entries.map((entry) => entry.term)).toContain('ActiveTwentyFirstSymbol')
  })

  it('invalidates the vocabulary cache on same-length draft content edits', async () => {
    const worktreePath = await createTempDir('orca-draft-hash-')
    const filePath = join(worktreePath, 'router.ts')
    await writeFile(filePath, 'export const DiskFallbackRouter = 1\n')
    const repo = makeRepo({ id: 'repo-hash', path: worktreePath, dictationVocabularySharing: true })
    const worktreeId = composeWorktreeId(repo.id, worktreePath)

    let draft = 'export const AlphaRouter = 1\n'
    const store = partialRuntimeStore({
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getWorkspaceSession: () => ({
        ...getDefaultWorkspaceSession(),
        activeWorktreeId: worktreeId,
        openFilesByWorktree: {
          [worktreeId]: [
            {
              filePath,
              relativePath: 'router.ts',
              worktreeId,
              language: 'typescript',
              dirtyDraftContent: draft
            }
          ]
        },
        activeFileIdByWorktree: { [worktreeId]: filePath }
      })
    })

    const first = await resolveExternalDictationVocabulary({
      store,
      worktreeId,
      worktreePath,
      now: 1_700_000_000_000
    })
    expect(first.entries.map((entry) => entry.term)).toContain('AlphaRouter')

    draft = 'export const BravoRouter = 1\n'
    const second = await resolveExternalDictationVocabulary({
      store,
      worktreeId,
      worktreePath,
      now: 1_700_000_001_000
    })
    expect(second.entries.map((entry) => entry.term)).toContain('BravoRouter')
    expect(second.entries.map((entry) => entry.term)).not.toContain('AlphaRouter')
    expect(second.revision).not.toBe(first.revision)
  })

  it('preserves session dirtyDraftContent when desktop context supplies openFilePaths', async () => {
    const worktreePath = await createTempDir('orca-context-draft-')
    const filePath = join(worktreePath, 'router.ts')
    await writeFile(filePath, 'export const SavedRouter = 1\n')
    const repo = makeRepo({ id: 'repo-draft', path: worktreePath })
    const worktreeId = composeWorktreeId(repo.id, worktreePath)
    const store = partialRuntimeStore({
      getSettings: () => ({
        voice: { ...getDefaultVoiceSettings(), enabled: true, dictationWorkspaceVocabulary: true }
      }),
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getWorkspaceSession: () => ({
        ...getDefaultWorkspaceSession(),
        activeWorktreeId: worktreeId,
        openFilesByWorktree: {
          [worktreeId]: [
            {
              filePath,
              relativePath: 'router.ts',
              worktreeId,
              language: 'typescript',
              dirtyDraftContent: 'export const UnsavedRouter = 2\n'
            }
          ]
        },
        activeFileIdByWorktree: { [worktreeId]: filePath }
      })
    })

    const terms = await resolveBuiltInDictationTerms(store, {
      worktreeId,
      worktreePath,
      openFilePaths: [filePath]
    })
    expect(terms.map((entry) => entry.term)).toContain('UnsavedRouter')
    expect(terms.map((entry) => entry.term)).not.toContain('SavedRouter')
  })

  it('refuses to scan local disk paths for workspaces owned by a remote SSH or runtime execution host', async () => {
    const localLookalikeDir = await createTempDir('orca-local-lookalike-')
    const filePath = join(localLookalikeDir, 'local.ts')
    await writeFile(filePath, 'export const WrongLocalHostSymbol = 1\n')
    const remoteRepo = makeRepo({
      id: 'repo-ssh',
      path: localLookalikeDir,
      executionHostId: 'ssh:prod-box',
      dictationTerms: [{ term: 'RemoteManualTerm', heardAs: 'remote manual' }]
    })
    const worktreeId = composeWorktreeId(remoteRepo.id, localLookalikeDir)
    const store = partialRuntimeStore({
      getSettings: () => ({
        voice: { ...getDefaultVoiceSettings(), enabled: true, dictationWorkspaceVocabulary: true }
      }),
      getRepo: (id) => (id === remoteRepo.id ? remoteRepo : undefined)
    })

    const terms = await resolveBuiltInDictationTerms(
      store,
      {
        worktreeId,
        worktreePath: localLookalikeDir,
        executionHostId: 'ssh:prod-box',
        openFilePaths: [filePath],
        conversationTerms: ['RemoteConversationSymbol']
      },
      {
        remoteDeps: {
          resolveEnvironmentIdForHost: async () => null
        }
      }
    )
    expect(terms.map((entry) => entry.term)).toContain('RemoteManualTerm')
    expect(terms.map((entry) => entry.term)).toContain('RemoteConversationSymbol')
    expect(terms.map((entry) => entry.term)).not.toContain('WrongLocalHostSymbol')
  })

  it('resolves remote runtime and managed SSH workspace file symbols via owner-side RPC without scanning local disk', async () => {
    const localCollisionDir = await createTempDir('orca-remote-collision-')
    await writeFile(join(localCollisionDir, 'index.ts'), 'export const LocalCollisionSymbol = 1\n')
    const runtimeRepo = makeRepo({
      id: 'repo-runtime',
      path: localCollisionDir,
      executionHostId: 'runtime:env-prod',
      dictationTerms: [{ term: 'ManualOverrideTerm', heardAs: 'remote pitch' }]
    })
    const runtimeWorktreeId = composeWorktreeId(runtimeRepo.id, localCollisionDir)
    const store = partialRuntimeStore({
      getSettings: () => ({
        voice: { ...getDefaultVoiceSettings(), enabled: true, dictationWorkspaceVocabulary: true }
      }),
      getRepo: (id) => (id === runtimeRepo.id ? runtimeRepo : undefined)
    })

    const rpcOk = (id: string, result: unknown): RuntimeRpcResponse<unknown> => ({
      id,
      ok: true,
      result,
      _meta: { runtimeId: 'remote-runtime-1' }
    })

    const remoteCalls: {
      environmentId: string
      method: string
      params: Record<string, unknown>
    }[] = []
    const runtimeTerms = await resolveBuiltInDictationTerms(
      store,
      {
        worktreeId: runtimeWorktreeId,
        executionHostId: 'runtime:env-prod',
        openFileRelativePaths: ['src/audio.ts', '.env', '../outside.ts'],
        conversationTerms: ['RemoteChatSymbol']
      },
      {
        remoteDeps: {
          callRemoteRuntime: async ({
            environmentId,
            method,
            params
          }): Promise<RuntimeRpcResponse<unknown>> => {
            remoteCalls.push({ environmentId, method, params })
            if (method === 'speech.dictation.workspaceSymbols') {
              return rpcOk('1', {
                candidates: [
                  { term: 'RemotePitch', score: 120 },
                  { term: 'RemoteAudioGraph', score: 100 },
                  { term: 'RemoteWorkerPool', score: 80 }
                ],
                completed: true
              })
            }
            return { id: '5', ok: false, error: { code: 'not_found', message: 'not found' } }
          }
        }
      }
    )

    const runtimeTermNames = runtimeTerms.map((entry) => entry.term)
    expect(remoteCalls).toHaveLength(1)
    expect(remoteCalls[0]).toMatchObject({
      environmentId: 'env-prod',
      method: 'speech.dictation.workspaceSymbols',
      params: {
        worktree: `id:${runtimeWorktreeId}`,
        openFileRelativePaths: ['src/audio.ts']
      }
    })
    expect(runtimeTermNames).toContain('ManualOverrideTerm')
    expect(runtimeTermNames).toContain('RemoteAudioGraph')
    expect(runtimeTermNames).toContain('RemoteWorkerPool')
    expect(runtimeTermNames).toContain('RemoteChatSymbol')
    expect(runtimeTermNames).not.toContain('RemotePitch')
    expect(runtimeTermNames).not.toContain('LocalCollisionSymbol')

    // Managed SSH workspace resolves through its managed orcad environment without local disk reads.
    const sshRepo = makeRepo({
      id: 'repo-managed-ssh',
      path: localCollisionDir,
      executionHostId: 'ssh:prod-box'
    })
    const sshWorktreeId = composeWorktreeId(sshRepo.id, localCollisionDir)
    const sshStore = partialRuntimeStore({
      getSettings: () => ({
        voice: { ...getDefaultVoiceSettings(), enabled: true, dictationWorkspaceVocabulary: true }
      }),
      getRepo: (id) => (id === sshRepo.id ? sshRepo : undefined)
    })
    const sshTerms = await resolveBuiltInDictationTerms(
      sshStore,
      {
        worktreeId: sshWorktreeId,
        executionHostId: 'ssh:prod-box',
        openFileRelativePaths: ['src/ssh_service.ts']
      },
      {
        remoteDeps: {
          resolveEnvironmentIdForHost: async (hostId) =>
            hostId === 'ssh:prod-box' ? 'managed-ssh-env-1' : null,
          callRemoteRuntime: async ({
            environmentId,
            method
          }): Promise<RuntimeRpcResponse<unknown>> => {
            if (
              environmentId === 'managed-ssh-env-1' &&
              method === 'speech.dictation.workspaceSymbols'
            ) {
              return rpcOk('ssh-1', {
                candidates: [{ term: 'ManagedSshSymbol', score: 100 }],
                completed: true
              })
            }
            return { id: 'ssh-2', ok: false, error: { code: 'not_found', message: 'not found' } }
          }
        }
      }
    )
    expect(sshTerms.map((entry) => entry.term)).toContain('ManagedSshSymbol')
    expect(sshTerms.map((entry) => entry.term)).not.toContain('LocalCollisionSymbol')
  })

  it('delegates remote external sharing to the owning host and fails closed when owner disables sharing', async () => {
    const repo = makeRepo({
      id: 'repo-remote-share',
      path: '/srv/remote-share',
      executionHostId: 'runtime:env-share',
      dictationVocabularySharing: true
    })
    const worktreeId = composeWorktreeId(repo.id, '/srv/remote-share')
    const store = partialRuntimeStore({
      getSettings: () => ({ voice: { ...getDefaultVoiceSettings(), enabled: false } }),
      getRepo: (id) => (id === repo.id ? repo : undefined)
    })

    const methodsCalled: string[] = []
    const disabled = await resolveExternalDictationVocabulary({
      store,
      worktreeId,
      remoteDeps: {
        callRemoteRuntime: async ({ method }): Promise<RuntimeRpcResponse<unknown>> => {
          methodsCalled.push(method)
          return {
            id: 'share-off',
            ok: true,
            result: {
              schemaVersion: 1,
              worktreeId,
              repoId: repo.id,
              revision: '0000000000000000',
              generatedAt: new Date(1_000).toISOString(),
              expiresAt: new Date(301_000).toISOString(),
              shared: false,
              entries: [{ term: 'ShouldBeIgnoredWhenUnshared', aliases: [], source: 'workspace' }]
            },
            _meta: { runtimeId: 'remote-share-1' }
          }
        }
      }
    })
    expect(methodsCalled).toEqual(['speech.dictation.vocabulary'])
    expect(disabled.shared).toBe(false)
    expect(disabled.entries).toEqual([])
  })

  it('skips remote-owned persisted open files in local session collection so remote drafts never leak locally', async () => {
    const worktreePath = await createTempDir('orca-skip-remote-open-')
    const localFile = join(worktreePath, 'local.ts')
    const collidingPath = join(worktreePath, 'remote_shadow.ts')
    await writeFile(localFile, 'export const GenuineLocalSymbol = 1\n')
    await writeFile(collidingPath, 'export const WrongShadowLocalFile = 1\n')
    const repo = makeRepo({ id: 'repo-local-mix', path: worktreePath })
    const worktreeId = composeWorktreeId(repo.id, worktreePath)
    const store = partialRuntimeStore({
      getSettings: () => ({
        voice: { ...getDefaultVoiceSettings(), enabled: true, dictationWorkspaceVocabulary: true }
      }),
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getWorkspaceSession: () => ({
        ...getDefaultWorkspaceSession(),
        activeWorktreeId: worktreeId,
        openFilesByWorktree: {
          [worktreeId]: [
            {
              filePath: localFile,
              relativePath: 'local.ts',
              worktreeId,
              language: 'typescript'
            },
            {
              filePath: collidingPath,
              relativePath: 'remote_shadow.ts',
              worktreeId,
              language: 'typescript',
              externalSshTargetId: 'ssh-prod',
              dirtyDraftContent: 'export const LeakedSshDraftSymbol = 2\n'
            },
            {
              filePath: join(worktreePath, 'runtime_shadow.ts'),
              relativePath: 'runtime_shadow.ts',
              worktreeId,
              language: 'typescript',
              runtimeEnvironmentId: 'env-remote',
              dirtyDraftContent: 'export const LeakedRuntimeDraftSymbol = 3\n'
            }
          ]
        },
        activeFileIdByWorktree: { [worktreeId]: localFile }
      })
    })

    const terms = await resolveBuiltInDictationTerms(store, {
      worktreeId,
      worktreePath,
      openFilePaths: [localFile]
    })
    const names = terms.map((entry) => entry.term)
    expect(names).toContain('GenuineLocalSymbol')
    expect(names).not.toContain('LeakedSshDraftSymbol')
    expect(names).not.toContain('LeakedRuntimeDraftSymbol')
  })

  it('does not cache timed-out remote scans so a later retry fetches remote symbols cleanly', async () => {
    const repo = makeRepo({
      id: 'repo-timeout',
      path: '/srv/remote-timeout',
      executionHostId: 'runtime:env-slow',
      dictationTerms: [{ term: 'ManualFallbackTerm', heardAs: 'manual fallback' }]
    })
    const worktreeId = composeWorktreeId(repo.id, '/srv/remote-timeout')
    const store = partialRuntimeStore({
      getSettings: () => ({
        voice: { ...getDefaultVoiceSettings(), enabled: true, dictationWorkspaceVocabulary: true }
      }),
      getRepo: (id) => (id === repo.id ? repo : undefined)
    })

    let rpcCalls = 0
    const slowRemoteDeps = {
      callRemoteRuntime: async ({
        signal
      }: {
        environmentId: string
        method: string
        params: Record<string, unknown>
        timeoutMs: number
        signal?: AbortSignal
      }): Promise<RuntimeRpcResponse<unknown>> => {
        rpcCalls += 1
        if (rpcCalls === 1) {
          // Hang the first call until the startup timeout aborts its signal.
          await new Promise<void>((resolveAbort) => {
            if (signal?.aborted) {
              resolveAbort()
              return
            }
            signal?.addEventListener('abort', () => resolveAbort(), { once: true })
          })
          return { id: 'aborted', ok: false, error: { code: 'aborted', message: 'aborted' } }
        }
        return {
          id: 'ok',
          ok: true,
          result: {
            candidates: [{ term: 'RecoveredRemoteSymbol', score: 100 }],
            completed: true
          },
          _meta: { runtimeId: 'remote-slow-1' }
        }
      }
    }

    const first = await resolveBuiltInDictationTerms(
      store,
      {
        worktreeId,
        executionHostId: 'runtime:env-slow',
        openFileRelativePaths: ['src/audio.ts'],
        conversationTerms: ['ConversationFallbackSymbol']
      },
      { timeoutMs: 30, remoteDeps: slowRemoteDeps }
    )
    expect(first.map((entry) => entry.term)).toContain('ManualFallbackTerm')
    expect(first.map((entry) => entry.term)).toContain('ConversationFallbackSymbol')
    expect(first.map((entry) => entry.term)).not.toContain('RecoveredRemoteSymbol')

    const retry = await resolveBuiltInDictationTerms(
      store,
      {
        worktreeId,
        executionHostId: 'runtime:env-slow',
        openFileRelativePaths: ['src/audio.ts'],
        conversationTerms: ['ConversationFallbackSymbol']
      },
      { timeoutMs: 500, remoteDeps: slowRemoteDeps }
    )
    expect(rpcCalls).toBeGreaterThanOrEqual(2)
    expect(retry.map((entry) => entry.term)).toContain('RecoveredRemoteSymbol')
  })
})
