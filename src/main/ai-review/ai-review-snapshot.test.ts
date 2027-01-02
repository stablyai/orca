import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { sweepAbandonedAiReviewSnapshots } from './ai-review-snapshot'

let root: string | undefined
afterEach(() => (root ? rm(root, { recursive: true, force: true }) : undefined))

describe('sweepAbandonedAiReviewSnapshots', () => {
  it('removes only snapshots whose owning process exited', async () => {
    root = await mkdtemp(path.join(tmpdir(), 'snapshot-sweep-'))
    const exitedPid = spawnSync(process.execPath, ['-e', '']).pid
    const folder = async (name: string, owner?: number): Promise<string> => {
      const dir = path.join(root!, name)
      await mkdir(path.join(dir, 'tree'), { recursive: true })
      if (owner !== undefined) {
        await writeFile(path.join(dir, 'owner-pid'), String(owner))
      }
      return dir
    }
    const abandoned = await folder('orca-ai-review-dead', exitedPid)
    const live = await folder('orca-ai-review-live', process.ppid)
    const starting = await folder('orca-ai-review-new')
    const foreign = await folder('other-tool-dead', exitedPid)
    await sweepAbandonedAiReviewSnapshots(root)
    expect([abandoned, live, starting, foreign].map((dir) => existsSync(dir))).toEqual([
      false,
      true,
      true,
      true
    ])
  })
})
