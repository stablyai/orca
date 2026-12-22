import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as legacyResume from './codex-legacy-session-resume'
import { moveCodexThreadIntoAccountHome } from './codex-thread-account-move'

const thread = '01a1873b-dd61-7641-926c-60dddd810887'
const plain = `rollout-2026-10-29T16-06-51-${thread}.jsonl`
const compressed = `${plain}.zst`

describe('moving a compressed Codex thread into another account home', () => {
  let root: string
  let from: string
  let to: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'codex-account-move-'))
    // The move also searches the default homes, which must not be this machine's.
    vi.stubEnv('HOME', join(root, 'home'))
    vi.stubEnv('USERPROFILE', join(root, 'home'))
    vi.stubEnv('CODEX_HOME', '')
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    ;[from, to] = [join(root, 'from'), join(root, 'to')]
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })

  const at = (home: string, name = compressed) => join(home, 'sessions', '2026', '10', '29', name)

  // Codex keeps a rollout's mtime when it compresses it.
  async function rollout(home: string, contents: string, name = compressed, modified = 1_000) {
    await mkdir(dirname(at(home, name)), { recursive: true })
    await writeFile(at(home, name), contents)
    await utimes(at(home, name), modified, modified)
  }

  const move = () =>
    moveCodexThreadIntoAccountHome({ threadId: thread, fromHome: from, toHome: to })

  it('brings the compressed rollout along', async () => {
    await rollout(from, 'source')
    await move()
    expect(await readFile(at(to), 'utf8')).toBe('source')
  })

  it('keeps a compressed rollout in the target unless the source has newer turns', async () => {
    await rollout(to, 'target', compressed, 2_000)
    await rollout(from, 'source')
    await move()
    expect(await readFile(at(to), 'utf8')).toBe('target')

    await rm(at(from))
    await rollout(from, 'older', plain, 1_000)
    await move()
    await expect(readFile(at(to, plain))).rejects.toThrow('ENOENT')

    await rollout(from, 'newer', plain, 3_000)
    await move()
    expect(await readFile(at(to, plain), 'utf8')).toBe('newer')
  })

  it('brings the plain rollout another home kept appending to, not a stale compressed one', async () => {
    await rollout(from, 'stale', compressed, 1_000)
    await rollout(join(root, 'home', '.codex'), 'current', plain, 2_000)
    await move()
    expect(await readFile(at(to, plain), 'utf8')).toBe('current')
    await expect(readFile(at(to))).rejects.toThrow('ENOENT')
  })

  it('brings the current plain rollout beside a stale compressed one in the target', async () => {
    await rollout(to, 'stale', compressed, 1_000)
    await rollout(from, 'current', compressed, 3_000)
    await rollout(join(root, 'home', '.codex'), 'current', plain, 3_000)
    await move()
    expect(await readFile(at(to, plain), 'utf8')).toBe('current')
    expect(await readFile(at(to), 'utf8')).toBe('stale')
  })

  it('replaces a stale plain rollout in the target with a newer compressed rollout from the source', async () => {
    await rollout(to, 'stale-plain', plain, 1_000)
    await rollout(from, 'newer-compressed', compressed, 3_000)
    await move()
    expect(await readFile(at(to), 'utf8')).toBe('newer-compressed')
    await expect(readFile(at(to, plain))).rejects.toThrow('ENOENT')
  })

  it('replaces a stale compressed rollout in the target with a newer compressed rollout from the source', async () => {
    await rollout(to, 'stale-compressed', compressed, 1_000)
    await rollout(from, 'newer-compressed', compressed, 3_000)
    await move()
    expect(await readFile(at(to), 'utf8')).toBe('newer-compressed')
  })

  it('replaces both stale twins in the target when target plain is newer than target compressed', async () => {
    await rollout(to, 'older-compressed', compressed, 500)
    await rollout(to, 'stale-plain', plain, 1_000)
    await rollout(from, 'newer-compressed', compressed, 3_000)
    await move()
    expect(await readFile(at(to), 'utf8')).toBe('newer-compressed')
    await expect(readFile(at(to, plain))).rejects.toThrow('ENOENT')
  })

  it('replaces both stale twins in the target when target compressed is newer than target plain', async () => {
    await rollout(to, 'older-plain', plain, 500)
    await rollout(to, 'stale-compressed', compressed, 1_000)
    await rollout(from, 'newer-compressed', compressed, 3_000)
    await move()
    expect(await readFile(at(to), 'utf8')).toBe('newer-compressed')
    expect(await readdir(dirname(at(to)))).toEqual([compressed])
  })

  it('replaces a plain twin the target already outdated when the source plain is newest', async () => {
    await rollout(to, 'older-plain', plain, 500)
    await rollout(to, 'stale-compressed', compressed, 1_000)
    await rollout(from, 'newest-plain', plain, 3_000)
    await move()
    expect(await readFile(at(to, plain), 'utf8')).toBe('newest-plain')
    expect(await readFile(at(to), 'utf8')).toBe('stale-compressed')
  })

  it('brings every rollout segment of a reverted thread along', async () => {
    const continuation = `rollout-2026-12-17T09-00-00-${thread}_01a23f6f-9eb9-7cc3-b286-eeb08a45e5fb.jsonl`
    const reverted = `rollout-2026-12-18T09-00-00-${thread}_01a24f34-b902-7b40-8dd4-1b544fa779a2.jsonl.zst`
    await rollout(from, 'before-revert', plain)
    for (const [day, name] of [
      ['17', continuation],
      ['18', reverted]
    ]) {
      const segment = join(from, 'sessions', '2026', '12', day, name)
      await mkdir(dirname(segment), { recursive: true })
      await writeFile(segment, `segment-${day}`)
    }
    await move()
    expect(await readFile(at(to, plain), 'utf8')).toBe('before-revert')
    expect(await readFile(join(to, 'sessions', '2026', '12', '17', continuation), 'utf8')).toBe(
      'segment-17'
    )
    expect(await readFile(join(to, 'sessions', '2026', '12', '18', reverted), 'utf8')).toBe(
      'segment-18'
    )
  })

  it('restores both target twins if replacement installation fails', async () => {
    await rollout(to, 'older-plain', plain, 500)
    await rollout(to, 'target-backup', compressed, 1_000)
    await rollout(from, 'newer-compressed', compressed, 3_000)
    const spy = vi
      .spyOn(legacyResume, 'prepareCodexAccountRestartResume')
      .mockRejectedValueOnce(new Error('install-failed'))
    try {
      await expect(move()).rejects.toThrow('install-failed')
      expect(await readFile(at(to), 'utf8')).toBe('target-backup')
      expect(await readFile(at(to, plain), 'utf8')).toBe('older-plain')
      expect((await readdir(dirname(at(to)))).sort()).toEqual([plain, compressed])
    } finally {
      spy.mockRestore()
    }
  })

  it('replaces an older plain target with a newer plain extension, keeps a newer target, and preserves hard links', async () => {
    await rollout(to, 'turn-1\n', plain, 1_000)
    await rollout(from, 'turn-1\nturn-2\n', plain, 2_000)
    await move()
    expect(await readFile(at(to, plain), 'utf8')).toBe('turn-1\nturn-2\n')
    expect(await readFile(at(from, plain), 'utf8')).toBe('turn-1\nturn-2\n')

    // Hard-linked files stay the same inode with no copy.
    await rm(at(to, plain))
    await rm(at(from, plain))
    await rollout(from, 'shared-turn\n', plain, 2_000)
    await mkdir(dirname(at(to, plain)), { recursive: true })
    await link(at(from, plain), at(to, plain))
    const beforeIno = (await stat(at(to, plain), { bigint: true })).ino
    await move()
    expect((await stat(at(to, plain), { bigint: true })).ino).toBe(beforeIno)

    // Older source never replaces a newer target, even with a newer mtime.
    await rm(at(to, plain))
    await rm(at(from, plain))
    await rollout(to, 'turn-1\nturn-2\n', plain, 1_000)
    await rollout(from, 'turn-1\n', plain, 5_000)
    await move()
    expect(await readFile(at(to, plain), 'utf8')).toBe('turn-1\nturn-2\n')
  })

  it('refuses diverged plain copies without deleting or modifying either file', async () => {
    await rollout(to, 'turn-1\ntarget-branch\n', plain, 1_000)
    await rollout(from, 'turn-1\nsource-branch\n', plain, 2_000)
    await expect(move()).rejects.toThrow(/diverged/i)
    expect(await readFile(at(to, plain), 'utf8')).toBe('turn-1\ntarget-branch\n')
    expect(await readFile(at(from, plain), 'utf8')).toBe('turn-1\nsource-branch\n')
  })

  it('leaves source and old target intact when plain replacement fails', async () => {
    await rollout(to, 'turn-1\n', plain, 1_000)
    await rollout(from, 'turn-1\nturn-2\n', plain, 2_000)
    const spy = vi
      .spyOn(legacyResume, 'prepareCodexAccountRestartResume')
      .mockRejectedValueOnce(new Error('copy-failed'))
    try {
      await expect(move()).rejects.toThrow('copy-failed')
      expect(await readFile(at(to, plain), 'utf8')).toBe('turn-1\n')
      expect(await readFile(at(from, plain), 'utf8')).toBe('turn-1\nturn-2\n')
      expect(await readdir(dirname(at(to, plain)))).toEqual([plain])
    } finally {
      spy.mockRestore()
    }
  })
})
