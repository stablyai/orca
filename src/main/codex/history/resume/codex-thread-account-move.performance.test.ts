import { appendFileSync } from 'node:fs'
import fs, { rename, link, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { moveCodexThreadIntoAccountHome } from './codex-thread-account-move'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>()
  return {
    ...actual,
    rename: vi.fn(actual.rename),
    link: vi.fn(actual.link),
    copyFile: vi.fn(actual.copyFile)
  }
})

let root: string
afterEach(async () => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  await fs.rm(root, { recursive: true, force: true })
})

it.each([100, 1000, 'append target', 'append source'] as const)(
  'stops before publication after a change during comparison (%s)',
  async (scenario) => {
    root = await fs.mkdtemp(join(tmpdir(), 'codex-move-'))
    vi.stubEnv('HOME', root)
    vi.stubEnv('USERPROFILE', root)
    vi.stubEnv('CODEX_HOME', '')
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'data'))
    const threadId = '01a1873b-dd61-7641-926c-60dddd810887'
    const fromHome = join(root, 'from')
    const toHome = join(root, 'to')
    const dir = (home: string) => join(home, 'sessions', '2026', '10', '29')
    const name = (id: string) => `rollout-2026-10-29T16-06-51-${id}.jsonl`
    const source = join(dir(fromHome), name(threadId))
    const target = join(dir(toHome), name(threadId))
    for (const path of [dir(fromHome), dir(toHome), join(toHome, 'thread-writer-locks')]) {
      await fs.mkdir(path, { recursive: true })
    }
    if (typeof scenario === 'number') {
      for (let i = 1; i < scenario; i++) {
        const file = name(threadId.slice(0, -12) + String(i).padStart(12, '0'))
        await Promise.all([
          fs.writeFile(join(dir(fromHome), file), ''),
          fs.writeFile(join(dir(toHome), file), '')
        ])
      }
    }
    const before = `${'a'.repeat(2 * 1024 * 1024)}\n`
    await fs.writeFile(source, `${before}b\n`)
    await fs.writeFile(target, before)
    const file = await fs.open(target)
    const proto = Object.getPrototypeOf(file)
    await file.close()
    let current = true
    let reads = 0
    const read = proto.read
    vi.spyOn(proto, 'read').mockImplementation(async function (this: unknown, ...args: unknown[]) {
      const result = await read.apply(this, args)
      if (++reads === 1) {
        if (typeof scenario === 'number') {
          current = false
        } else {
          appendFileSync(scenario === 'append target' ? target : source, 'local\n')
        }
      }
      return result
    })
    await moveCodexThreadIntoAccountHome({ threadId, fromHome, toHome, current: () => current })
    expect(reads).toBeGreaterThan(0)
    if (typeof scenario === 'number') {
      expect(reads).toBe(1)
      expect(vi.mocked(link).mock.calls.length + vi.mocked(copyFile).mock.calls.length).toBe(0)
    }
    expect(vi.mocked(rename).mock.calls.length).toBe(0)
    expect((await fs.readFile(target, 'utf8')).slice(before.length - 1)).toBe(
      scenario === 'append target' ? '\nlocal\n' : '\n'
    )
  }
)
