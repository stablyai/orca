import {
  appendFile,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  stat,
  truncate,
  unlink,
  utimes,
  writeFile,
  type FileHandle
} from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { assertAdoptedSourceWitness } from '../journal-domain-adopted-witness'
import {
  admitClaudeImportActive,
  admitClaudeImportInstall,
  admitClaudeImportPreparation
} from './journal-claude-import-admission'
import {
  openClaudeImportSnapshot,
  reclaimClaudeImportSnapshots
} from './journal-claude-import-snapshot'
import {
  a,
  next,
  sessionId,
  u,
  setupClaudeImportFixture
} from './journal-claude-import.test-fixture'

const fixture = setupClaudeImportFixture()
const { prepare, snapshotRoots } = fixture

it('removes proved snapshot after busy append between prove and close', async () => {
  const prepared = await prepare([u, a])
  const witness = await prepared.prove()
  expect(witness.path).toBe(fixture.source)
  await appendFile(fixture.source, `${JSON.stringify(next)}\n`)
  await prepared.close()
  expect(await snapshotRoots()).toEqual([])
})

it('retains proved snapshot if source is rewritten in place between prove and close', async () => {
  const original = `${[u, a].map((entry) => JSON.stringify(entry)).join('\n')}\n`
  await writeFile(fixture.source, original)
  const prepared = await prepare()
  await prepared.prove()
  await writeFile(fixture.source, original.replace('"text":"a"', '"text":"z"'))
  await prepared.close()
  expect(await snapshotRoots()).toHaveLength(1)
})

it('rejects same-size mtime-restored rewrite and rewrite+append before prove', async () => {
  const original = `${[u, a].map((entry) => JSON.stringify(entry)).join('\n')}\n`
  await writeFile(fixture.source, original)
  const fixedTime = new Date('2026-11-20T10:00:00.000Z')
  await utimes(fixture.source, fixedTime, fixedTime)
  const prepared = await prepare()
  await writeFile(fixture.source, original.replace('"text":"a"', '"text":"b"'))
  await utimes(fixture.source, fixedTime, fixedTime)
  await expect(prepared.prove()).rejects.toMatchObject({ code: 'ERR_ORCA_ADOPTED_SOURCE_CHANGED' })
  await prepared.close()
})

it('validates final pathname witness against replace, unlink, rewrite, and append', async () => {
  const prepared = await prepare([u, a])
  const witness = await prepared.prove()
  assertAdoptedSourceWitness(witness)

  await appendFile(fixture.source, `${JSON.stringify(next)}\n`)
  assertAdoptedSourceWitness(witness)

  const replaced = join(fixture.root, '-workspace', 'replacement.jsonl')
  await writeFile(replaced, `${JSON.stringify(u)}\n`)
  await rename(replaced, fixture.source)
  expect(() => assertAdoptedSourceWitness(witness)).toThrow()

  await unlink(fixture.source)
  expect(() => assertAdoptedSourceWitness(witness)).toThrow()
  await prepared.close()
})

it('reclaims verified crash-left snapshots on startup while preserving sole copies', async () => {
  const { directory, root, source } = fixture
  const content = `${[u, a].map((entry) => JSON.stringify(entry)).join('\n')}\n`
  await writeFile(source, content)
  await mkdir(directory, { recursive: true })

  // 1. Empty crash root -> removed
  const emptyRoot = join(directory, 'import-Empty1')
  await mkdir(join(emptyRoot, 'projects', '-workspace'), { recursive: true })

  // 2. Verified partial crash copy (source still covers its prefix) -> removed
  const verifiedRoot = join(directory, 'import-Verif1')
  const verifiedRel = join('projects', '-workspace', `${sessionId}.jsonl`)
  await mkdir(join(verifiedRoot, 'projects', '-workspace'), { recursive: true })
  await writeFile(join(verifiedRoot, verifiedRel), content.slice(0, 64))
  await writeFile(
    join(verifiedRoot, 'meta.json'),
    JSON.stringify({ version: 1, sourcePath: source, snapshotRelPath: verifiedRel })
  )

  // 3. Sole-copy crash snapshot (source vanished/truncated) -> preserved
  const soleRoot = join(directory, 'import-Sole01')
  const missingSource = join(root, '-workspace', 'deleted.jsonl')
  const soleRel = join('projects', '-workspace', `${sessionId}.jsonl`)
  await mkdir(join(soleRoot, 'projects', '-workspace'), { recursive: true })
  await writeFile(join(soleRoot, soleRel), content)
  await writeFile(
    join(soleRoot, 'meta.json'),
    JSON.stringify({ version: 1, sourcePath: missingSource, snapshotRelPath: soleRel })
  )

  // 4. Unrelated directory -> untouched
  const unrelated = join(directory, 'keep-me')
  await mkdir(unrelated)

  await reclaimClaudeImportSnapshots(
    directory,
    Number.MAX_SAFE_INTEGER,
    new AbortController().signal
  )

  const remaining = (await readdir(directory)).sort()
  expect(remaining).toEqual(['import-Sole01', 'keep-me'])

  // If the original is truncated below snapshot size, preserve it too.
  await writeFile(missingSource, content)
  await truncate(missingSource, 10)
  await reclaimClaudeImportSnapshots(
    directory,
    Number.MAX_SAFE_INTEGER,
    new AbortController().signal
  )
  expect((await readdir(directory)).sort()).toEqual(['import-Sole01', 'keep-me'])
})

it('serializes concurrent preparations, bounds retained imports to two, and aborts queued waiters', async () => {
  const releaseFirst = await admitClaudeImportPreparation()
  const controller = new AbortController()
  const queued = admitClaudeImportPreparation(controller.signal)
  let secondGranted = false
  const second = admitClaudeImportPreparation().then((release) => {
    secondGranted = true
    return release
  })
  controller.abort(new Error('cancelled while queued'))
  await expect(queued).rejects.toThrow('cancelled while queued')
  expect(secondGranted).toBe(false)
  releaseFirst()
  const releaseSecond = await second
  expect(secondGranted).toBe(true)
  releaseSecond()

  const activeOne = await admitClaudeImportActive()
  const activeTwo = await admitClaudeImportActive()
  let thirdAdmitted = false
  const thirdPromise = admitClaudeImportActive().then((release) => {
    thirdAdmitted = true
    return release
  })
  await Promise.resolve()
  expect(thirdAdmitted).toBe(false)
  activeOne()
  const activeThree = await thirdPromise
  expect(thirdAdmitted).toBe(true)
  activeTwo()
  activeThree()
})

it('completes three concurrent imports without deadlocking when one retries on source change', async () => {
  // Reproduces the 3-way cycle: A and B hold active permits, C waits, A releases install before recapture.
  const completed: string[] = []
  const run = async (id: string, failOnce: boolean) => {
    let releaseActive = await admitClaudeImportActive()
    let retry = failOnce
    try {
      while (true) {
        const releaseInstall = await admitClaudeImportInstall()
        let needsRetry = false
        try {
          if (retry) {
            retry = false
            needsRetry = true
          } else {
            completed.push(id)
            return
          }
        } finally {
          releaseInstall()
        }
        if (needsRetry) {
          releaseActive()
          releaseActive = await admitClaudeImportActive()
        }
      }
    } finally {
      releaseActive()
    }
  }
  await Promise.all([run('A', true), run('B', false), run('C', false)])
  expect(completed.sort()).toEqual(['A', 'B', 'C'])
})

it.each(['replace', 'rewrite'])(
  'preserves the snapshot when the source changes in a prefix read (%s)',
  async (change) => {
    const { directory, root, source } = fixture
    const content = `${[u, a].map((entry) => JSON.stringify(entry)).join('\n')}\n`
    const replacement = join(root, '-workspace', 'atomic-replacement.jsonl')
    const probe = await open(source, 'a+')
    const prototype: Pick<FileHandle, 'read'> = Object.getPrototypeOf(probe)
    await probe.close()
    const read = prototype.read

    for (const cleanup of ['startup', 'live']) {
      await writeFile(source, content)
      const target = join(directory, cleanup)
      const snapshot = await openClaudeImportSnapshot(source, target, sessionId)
      await snapshot.copy(() => {})
      await snapshot.prove()
      const suffix = `${JSON.stringify(next)}\n`
      await appendFile(source, suffix)
      if (cleanup === 'startup') {
        expect(await snapshot.close(AbortSignal.abort())).toBe(false)
      }
      await writeFile(replacement, content.replace('"text":"a"', '"text":"z"') + suffix)
      const before = await stat(source, { bigint: true })
      let changed = false
      const spy = vi.spyOn(prototype, 'read').mockImplementation(async function (
        this: FileHandle,
        ...args: Parameters<FileHandle['read']>
      ) {
        const first = !changed
        changed = true
        const result = await read.apply(this, args)
        if (first) {
          if (change === 'replace') {
            await rename(replacement, source)
          } else {
            await writeFile(source, content.replace('"text":"a"', '"text":"z"') + suffix, {
              flag: 'r+'
            })
            await utimes(source, 1, 1)
          }
        }
        return result
      })
      try {
        if (cleanup === 'startup') {
          await reclaimClaudeImportSnapshots(
            target,
            Number.MAX_SAFE_INTEGER,
            new AbortController().signal
          )
        } else {
          expect(await snapshot.close(new AbortController().signal)).toBe(false)
        }
      } finally {
        spy.mockRestore()
      }
      const after = await stat(source, { bigint: true })
      expect(after.size).toBe(before.size)
      if (change === 'rewrite') {
        expect(after.ino).toBe(before.ino)
        expect(after.mtimeNs).not.toBe(before.mtimeNs)
      }
      expect(changed).toBe(true)
      expect(await readFile(snapshot.path, 'utf8')).toBe(content)
    }
  }
)
