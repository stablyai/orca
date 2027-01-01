import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  getDefaultVoiceSettings,
  getDefaultWorkspaceSession
} from '#shared/orca-profiles/constants'
import type { Repo } from '#shared/repository/repo-types'
import { composeWorktreeId } from '#shared/worktree/id'
import { createDictationDictionary } from '#shared/speech/dictation/dictation-term-spelling'
import { partialRuntimeStore } from '../runtime/construction/test-context/runtime-store-partial-fixture'
import {
  clearWorkspaceDictationVocabularyCache,
  resolveBuiltInDictationTerms,
  resolveExternalDictationVocabulary
} from './workspace-dictation-vocabulary-service'
import { scanWorkspaceSymbols } from './workspace-symbol-scanner'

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
    const now = Date.now()
    for (let index = 0; index < 55; index += 1) {
      const file = join(worktree, 'src', `mod_${String(index).padStart(2, '0')}.ts`)
      await writeFile(file, `export const BoundedFileSymbol${index} = ${index}\n`)
      const time = new Date(now - (60 - index) * 1000)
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
})
