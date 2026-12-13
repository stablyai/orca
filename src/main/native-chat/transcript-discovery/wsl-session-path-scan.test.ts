import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const wslGatedStatMock = vi.hoisted(() => vi.fn())

vi.mock('../transcript-filesystem/wsl-transcript-fs-access', async () => {
  const { readdir, stat } = await import('node:fs/promises')
  return {
    wslGatedReaddir: (dirPath: string) => readdir(dirPath, { withFileTypes: true }),
    wslGatedStat: (...args: [string, string, AbortSignal | undefined]) => {
      wslGatedStatMock(...args)
      const [filePath, , signal] = args
      signal?.throwIfAborted()
      return stat(filePath)
    }
  }
})

import { findWslSessionPath } from './wsl-session-path-scan'

describe('findWslSessionPath', () => {
  let root: string
  const sessionId = '01a1873b-dd61-7641-926c-60dddd810887'

  beforeEach(async () => {
    wslGatedStatMock.mockClear()
    root = await mkdtemp(join(tmpdir(), 'wsl-session-scan-'))
  })

  afterEach(() => rm(root, { recursive: true, force: true }))

  it('discovers .jsonl.zst rollouts via wslGatedStat when includeCompressed is enabled and prefers the newer twin', async () => {
    const dir = join(root, '2026', '10', '29')
    await mkdir(dir, { recursive: true })
    const plain = join(dir, `rollout-2026-10-29T16-06-51-${sessionId}.jsonl`)
    const zst = `${plain}.zst`
    await writeFile(zst, 'compressed')
    await utimes(zst, 2_000, 2_000)

    expect(await findWslSessionPath('codex', root, sessionId)).toBeNull()
    expect(wslGatedStatMock).not.toHaveBeenCalled()

    const controller = new AbortController()
    expect(await findWslSessionPath('codex', root, sessionId, controller.signal, true)).toBe(zst)
    expect(wslGatedStatMock).toHaveBeenCalledWith(zst, 'scan', controller.signal)
    expect(wslGatedStatMock).toHaveBeenCalledWith(plain, 'scan', controller.signal)

    await writeFile(plain, 'stale')
    await utimes(plain, 1_000, 1_000)
    expect(await findWslSessionPath('codex', root, sessionId, controller.signal, true)).toBe(zst)

    await writeFile(plain, 'newer')
    await utimes(plain, 3_000, 3_000)
    expect(await findWslSessionPath('codex', root, sessionId, controller.signal, true)).toBe(plain)
  })

  it('aborts twin resolution when the caller signal aborts during WSL stat', async () => {
    const dir = join(root, '2026', '10', '29')
    await mkdir(dir, { recursive: true })
    const zst = join(dir, `rollout-2026-10-29T16-06-51-${sessionId}.jsonl.zst`)
    await writeFile(zst, 'compressed')

    const controller = new AbortController()
    wslGatedStatMock.mockImplementationOnce(() => {
      controller.abort(new Error('scan-cancelled'))
    })

    await expect(
      findWslSessionPath('codex', root, sessionId, controller.signal, true)
    ).rejects.toThrow('scan-cancelled')
  })
})
