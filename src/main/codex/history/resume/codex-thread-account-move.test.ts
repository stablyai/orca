import { link, mkdtemp, mkdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as transcriptFs from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  assertCodexThreadAccountDestination,
  moveCodexThreadIntoAccountHome
} from './codex-thread-account-move'

let fixtureDirectory: string | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  if (fixtureDirectory) {
    await rm(fixtureDirectory, { recursive: true, force: true })
  }
})

it('aborts a scoped move during the history walk before creating a destination copy', async () => {
  fixtureDirectory = await mkdtemp(join(tmpdir(), 'orca-account-history-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', fixtureDirectory)
  const fromHome = join(fixtureDirectory, 'a')
  const toHome = join(fixtureDirectory, 'b')
  const threadId = '20698035-7f6e-4be6-a355-71782f09b3dd'
  const relative = join('sessions', '2026', '12', '01', `rollout-${threadId}.jsonl`)
  const source = join(fromHome, relative)
  await mkdir(dirname(source), { recursive: true })
  await mkdir(toHome)
  await writeFile(source, '{"first":true}\n')

  const controller = new AbortController()
  const reason = new Error('stopped while starting')
  const readDirectory = transcriptFs.wslGatedReaddir
  vi.spyOn(transcriptFs, 'wslGatedReaddir').mockImplementation(async (path, priority, signal) => {
    const entries = await readDirectory(path, priority, signal)
    if (path === dirname(source)) {
      controller.abort(reason)
      vi.spyOn(entries[0]!, 'isDirectory').mockImplementation(() => {
        throw new Error('walk continued after cancellation')
      })
    }
    return entries
  })

  await expect(
    moveCodexThreadIntoAccountHome({
      fromHome,
      toHome,
      threadId,
      scoped: true,
      signal: controller.signal
    })
  ).rejects.toBe(reason)
  await expect(stat(join(toHome, relative))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('keeps private writer domains separate and refuses an older copy on a return move', async () => {
  fixtureDirectory = await mkdtemp(join(tmpdir(), 'orca-account-history-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', fixtureDirectory)
  const fromHome = join(fixtureDirectory, 'a')
  const toHome = join(fixtureDirectory, 'b')
  const threadId = '20698035-7f6e-4be6-a355-71782f09b3dd'
  const relative = join(
    'sessions',
    '2026',
    '12',
    '01',
    `rollout-2026-12-01T10-00-00-${threadId}.jsonl`
  )
  const source = join(fromHome, relative)
  const destination = join(toHome, relative)
  await Promise.all([
    mkdir(dirname(source), { recursive: true }),
    mkdir(join(toHome, 'thread-writer-locks'), { recursive: true })
  ])
  await writeFile(source, '{"first":true}\n')
  await moveCodexThreadIntoAccountHome({ fromHome, toHome, threadId, scoped: true })
  expect(await readFile(destination, 'utf8')).toBe('{"first":true}\n')
  expect((await stat(source)).ino).not.toBe((await stat(destination)).ino)
  await writeFile(destination, '{"first":true}\n{"second":true}\n')
  await expect(
    assertCodexThreadAccountDestination({ fromHome: toHome, toHome: fromHome, threadId })
  ).rejects.toThrow('different copy')
  expect(await readFile(source, 'utf8')).toBe('{"first":true}\n')
  await unlink(destination)
  await link(source, destination)
  await expect(assertCodexThreadAccountDestination({ fromHome, toHome, threadId })).rejects.toThrow(
    'without a shared writer lock'
  )
})
