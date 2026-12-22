import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { it, expect, vi } from 'vitest'
import { WRITER_LOCKS } from '../shared-store/codex-thread-writer-locks'
import { moveCodexThreadIntoAccountHome } from './codex-thread-account-move'

const threadId = '01a1873b-dd61-7641-926c-60dddd810887'
const name = `rollout-2026-10-29T16-06-51-${threadId}.jsonl`
const dir = (home: string) => join(home, 'sessions', '2026', '10', '29')

for (const mode of ['move', 'return'] as const) {
  it.each(['plain', 'compressed', 'pair'])(
    `updates the plain file beside a stale twin on ${mode} from %s`,
    async (source) => {
      const root = await mkdtemp(join(tmpdir(), 'codex-twins-'))
      const fromHome = join(root, 'from')
      const toHome = join(root, 'to')
      vi.stubEnv('HOME', root)
      vi.stubEnv('USERPROFILE', root)
      vi.stubEnv('CODEX_HOME', '')
      vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'data'))
      try {
        for (const path of [dir(fromHome), dir(toHome), join(toHome, WRITER_LOCKS)]) {
          await mkdir(path, { recursive: true })
        }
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
          expect(await readFile(compressed)).toEqual(stale)
        }
      } finally {
        vi.unstubAllEnvs()
        await rm(root, { recursive: true, force: true })
      }
    }
  )
}
