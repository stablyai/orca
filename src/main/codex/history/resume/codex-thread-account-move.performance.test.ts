import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as transcriptFs from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WRITER_LOCKS } from '../shared-store/codex-thread-writer-locks'
import {
  assertCodexThreadAccountDestination,
  moveCodexThreadIntoAccountHome
} from './codex-thread-account-move'

let fixtureDirectory: string | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  if (fixtureDirectory) {
    await rm(fixtureDirectory, { recursive: true, force: true })
  }
})

// #54343: a shared history tree should be walked once for selection and once before resume.
it('walks shared history at most twice across selection and launch', async () => {
  fixtureDirectory = await mkdtemp(join(tmpdir(), 'orca-account-history-'))
  const fromHome = join(fixtureDirectory, 'a')
  const toHome = join(fixtureDirectory, 'b')
  const threadId = '20698035-7f6e-4be6-a355-71782f09b3dd'
  const rollout = join(
    fromHome,
    'sessions',
    '2026',
    '12',
    '01',
    `rollout-2026-12-01T10-00-00-${threadId}.jsonl`
  )
  await mkdir(dirname(rollout), { recursive: true })
  await mkdir(join(fromHome, WRITER_LOCKS))
  await mkdir(toHome)
  await writeFile(rollout, '{"first":true}\n')
  await symlink(join(fromHome, 'sessions'), join(toHome, 'sessions'), 'junction')
  await symlink(join(fromHome, WRITER_LOCKS), join(toHome, WRITER_LOCKS), 'junction')
  const readDirectory = transcriptFs.wslGatedReaddir
  let walks = 0
  vi.spyOn(transcriptFs, 'wslGatedReaddir').mockImplementation((path, priority, signal) => {
    if (path === join(fromHome, 'sessions') || path === join(toHome, 'sessions')) {
      walks++
    }
    return readDirectory(path, priority, signal)
  })

  const move = { fromHome, toHome, threadId }
  await assertCodexThreadAccountDestination({ ...move, requireSource: true })
  await moveCodexThreadIntoAccountHome({ ...move, scoped: true })

  expect(walks).toBe(2)
})
