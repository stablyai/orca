import { mkdir, mkdtemp, open, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { WRITER_LOCKS } from '../shared-store/codex-thread-writer-locks'
import { moveCodexThreadIntoAccountHome } from './codex-thread-account-move'

const threadId = '01a1873b-dd61-7641-926c-60dddd810887'
const name = `rollout-2026-10-29T16-06-51-${threadId}.jsonl`
const dir = (home: string) => join(home, 'sessions', '2026', '10', '29')

let root: string
let fromHome: string
let toHome: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'codex-twins-'))
  fromHome = join(root, 'from')
  toHome = join(root, 'to')
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  vi.stubEnv('CODEX_HOME', '')
  vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'data'))

  for (const path of [dir(fromHome), dir(toHome), join(toHome, WRITER_LOCKS)]) {
    await mkdir(path, { recursive: true })
  }
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

for (const mode of ['move', 'return'] as const) {
  it.each(['plain', 'compressed', 'pair'])(
    `updates the plain file beside a stale twin on ${mode} from %s`,
    async (source) => {
      const plain = join(dir(toHome), name)
      const compressed = `${plain}.zst`
      const stale = zstdCompressSync('one\n')
      const newest = 'one\ntwo\nthree\n'
      const incoming = join(dir(fromHome), name)
      if (source === 'pair') {
        await writeFile(incoming, 'one\n')
        await utimes(incoming, 1000, 1000)
      }
      const isPlain = source === 'plain'
      await writeFile(
        isPlain ? incoming : `${incoming}.zst`,
        isPlain ? newest : zstdCompressSync(newest)
      )
      await writeFile(compressed, stale)
      for (const stamp of [1000, 3000]) {
        await writeFile(plain, 'one\ntwo\n')
        await utimes(plain, 2000, 2000)
        await utimes(compressed, stamp, stamp)
        await moveCodexThreadIntoAccountHome({ threadId, fromHome, toHome, mode })
        expect(await readFile(plain, 'utf8')).toBe(newest)
        const kept = await readFile(compressed)
        expect(kept.length).toBe(stale.length)
        expect(kept.equals(stale)).toBe(true)
      }
    }
  )
}

it('keeps later writes through an existing append handle', async () => {
  const target = join(dir(toHome), name)
  await writeFile(join(dir(fromHome), name), 'one\ntwo\n')
  await writeFile(target, 'one\n')
  const writer = await open(target, 'a')
  try {
    await moveCodexThreadIntoAccountHome({ threadId, fromHome, toHome })
    await writer.write('three\n')
  } finally {
    await writer.close()
  }
  expect(await readFile(target, 'utf8')).toBe('one\ntwo\nthree\n')
})

it.each([
  [true, true],
  [true, false],
  [false, true],
  [false, false]
])(
  'uses the longer source despite its older date (plain %s, existing %s)',
  async (plain, existing) => {
    const incoming = join(dir(fromHome), name)
    const target = join(dir(toHome), name)
    const latest = 'one\ntwo\n'
    await writeFile(incoming, plain ? latest : 'one\n')
    await writeFile(`${incoming}.zst`, zstdCompressSync(plain ? 'one\n' : latest))
    await utimes(plain ? incoming : `${incoming}.zst`, 1000, 1000)
    if (existing) {
      await writeFile(target, 'one\n')
    }
    await moveCodexThreadIntoAccountHome({ threadId, fromHome, toHome })
    const result =
      existing || plain
        ? await readFile(target)
        : zstdDecompressSync(await readFile(`${target}.zst`))
    expect(result.toString()).toBe(latest)
  }
)
