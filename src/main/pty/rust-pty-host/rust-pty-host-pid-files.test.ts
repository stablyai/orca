import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readDetachedTerminalHostPids } from './rust-pty-host-pid-files'

describe('readDetachedTerminalHostPids', () => {
  const dirs: string[] = []

  afterEach(async () => {
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('collects valid v1 and v2 PIDs and fails closed if any record has an invalid PID', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'topo-host-pids-'))
    dirs.push(dir)
    await writeFile(join(dir, 'pty-host-v1.pid'), JSON.stringify({ pid: 101 }))
    await writeFile(join(dir, 'pty-host-v2.pid'), JSON.stringify({ pid: 202 }))
    expect((await readDetachedTerminalHostPids(dir))?.sort((a, b) => a - b)).toEqual([101, 202])

    for (const bad of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '202']) {
      await writeFile(join(dir, 'pty-host-v2.pid'), JSON.stringify({ pid: bad }))
      expect(await readDetachedTerminalHostPids(dir)).toBeNull()
    }

    await writeFile(join(dir, 'pty-host-v2.pid'), '{not-json')
    expect(await readDetachedTerminalHostPids(dir)).toBeNull()
  })
})
