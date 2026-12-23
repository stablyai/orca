import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { wslTranscriptFsTimeoutError } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { forEachSessionFile } from './session-scanner-discovery'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code })
}

async function sortedReaddir(dirPath: string) {
  const entries = await readdir(dirPath, { withFileTypes: true })
  return entries.sort((a, b) => a.name.localeCompare(b.name))
}

async function createTreeFixture() {
  const root = await mkdtemp(join(tmpdir(), 'session-scan-discovery-'))
  roots.push(root)
  const lockedChild = join(root, 'aaa-locked')
  const readableChild = join(root, 'zzz-readable')
  const siblingFile = join(readableChild, 'session.jsonl')
  await mkdir(lockedChild)
  await mkdir(readableChild)
  await writeFile(siblingFile, '{}\n')
  return { root, lockedChild, siblingFile }
}

async function collectStrict(
  root: string,
  readDirectory: (dirPath: string) => ReturnType<typeof sortedReaddir>
): Promise<string[]> {
  const found: string[] = []
  await forEachSessionFile(
    root,
    'codex',
    [],
    { extensions: new Set(['.jsonl']), strictErrors: true, readDirectory },
    (filePath) => {
      found.push(filePath)
    }
  )
  return found
}

it('skips unreadable child directories (EACCES and EPERM) under strictErrors and still visits siblings', async () => {
  const { root, lockedChild, siblingFile } = await createTreeFixture()

  for (const code of ['EACCES', 'EPERM'] as const) {
    const found = await collectStrict(root, async (dirPath) => {
      if (dirPath === lockedChild) {
        throw errno(code)
      }
      return sortedReaddir(dirPath)
    })
    expect(found).toEqual([siblingFile])
  }
})

it('still throws on root EACCES, child EIO, and child WslTranscriptFsError under strictErrors', async () => {
  const { root, lockedChild } = await createTreeFixture()

  await expect(
    collectStrict(root, async () => {
      throw errno('EACCES')
    })
  ).rejects.toMatchObject({ code: 'EACCES' })

  await expect(
    collectStrict(root, async (dirPath) => {
      if (dirPath === lockedChild) {
        throw errno('EIO')
      }
      return sortedReaddir(dirPath)
    })
  ).rejects.toMatchObject({ code: 'EIO' })

  const wslError = wslTranscriptFsTimeoutError()
  await expect(
    collectStrict(root, async (dirPath) => {
      if (dirPath === lockedChild) {
        throw wslError
      }
      return sortedReaddir(dirPath)
    })
  ).rejects.toBe(wslError)
})
