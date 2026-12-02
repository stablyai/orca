import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as transcriptFs from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { moveCodexThreadIntoAccountHome } from './codex-thread-account-move'

it.each([50_000, 500_000])(
  'walks %i shared rollouts once until the rollout moves',
  async (total) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-rollout-locator-'))
    const threadId = '20698035-7f6e-4be6-a355-71782f09b3dd'
    const fromHome = join(root, 'a')
    const toHome = join(root, 'b')
    const fromSessions = join(fromHome, 'sessions')
    const toSessions = join(toHome, 'sessions')
    const fileName = `rollout-2026-12-02T10-00-00-${threadId}.jsonl`
    const header = `${JSON.stringify({ type: 'session_meta', payload: { id: threadId } })}\n`
    const rollout = join(fromSessions, '2026', '12', '02', fileName)
    const bucket = dirname(rollout)
    const aliasBucket = join(toSessions, '2026', '12', '02')
    const unrelated = 'unrelated.jsonl'
    const readDirectory = transcriptFs.wslGatedReaddir
    let walks = 0
    let filenameChecks = 0
    const spy = vi
      .spyOn(transcriptFs, 'wslGatedReaddir')
      .mockImplementation(async (path, ...args) => {
        if (path === fromSessions || path === toSessions) {
          walks += 1
        }
        const entries = await readDirectory(path, ...args)
        if (path !== bucket && path !== aliasBucket) {
          return entries
        }
        const decoy = entries.find((entry) => entry.name === unrelated)!
        decoy.isFile = () => {
          filenameChecks += 1
          return true
        }
        // Scale the real walker without writing a half-million copies of an unrelated rollout.
        return [
          ...Array<typeof decoy>(total - 1).fill(decoy),
          ...entries.filter((entry) => entry !== decoy)
        ]
      })
    try {
      await mkdir(bucket, { recursive: true })
      await mkdir(toHome)
      await symlink(fromSessions, toSessions, 'junction')
      await writeFile(rollout, header)
      await writeFile(join(bucket, unrelated), '')

      await moveCodexThreadIntoAccountHome({ threadId, fromHome, toHome })
      await moveCodexThreadIntoAccountHome({ threadId, fromHome: toHome, toHome: fromHome })
      expect(walks).toBe(1)
      expect(filenameChecks).toBe(total - 1)

      await writeFile(rollout, '{"type":"session_meta","payload":{"id":"another-thread"}}\n')
      await moveCodexThreadIntoAccountHome({ threadId, fromHome, toHome })
      expect(walks).toBe(2)

      const moved = join(fromSessions, '2026', '12', '03', fileName)
      await mkdir(dirname(moved))
      await rename(rollout, moved)
      await writeFile(moved, header)
      await moveCodexThreadIntoAccountHome({ threadId, fromHome, toHome })
      await moveCodexThreadIntoAccountHome({ threadId, fromHome, toHome })
      expect(walks).toBe(3)
    } finally {
      spy.mockRestore()
      await rm(root, { recursive: true, force: true })
    }
  }
)
