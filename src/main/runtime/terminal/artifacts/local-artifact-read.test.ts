import { describe, expect, it, vi } from 'vitest'
import { constants, mkdtemp, rm, writeFile, type FileHandle } from 'node:fs/promises'
import type * as NodeFs from 'node:fs/promises'
import type * as AsarTransparentFs from '../../../filesystem/asar-transparent-fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TerminalFileGrant } from './file-grants'
import { hashTerminalArtifactContent } from './artifact-integrity'
import {
  openLocalTerminalArtifactGrant,
  readLocalTerminalArtifactRangeFromHandle
} from './local-artifact-read'
import { statLocalTerminalArtifact } from './artifact-stat'

const driveFixture = vi.hoisted((): { path?: string; realPath?: string } => ({}))
const uncFile = String.raw`\\wsl.localhost\Ubuntu\mnt\c\fixtures\notes.txt`
const driveFile = String.raw`C:\fixtures\notes.txt`

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFs>()
  return {
    ...fs,
    open: (path: string, flags?: number | string) =>
      fs.open(path === driveFile && driveFixture.path ? driveFixture.path : path, flags)
  }
})

vi.mock('../../../filesystem/asar-transparent-fs', async (importOriginal) => {
  const fs = await importOriginal<typeof AsarTransparentFs>()
  return {
    ...fs,
    realpathWithoutArchiveLock: (path: string) =>
      path === driveFile && driveFixture.realPath
        ? Promise.resolve(driveFixture.realPath)
        : fs.realpathWithoutArchiveLock(path)
  }
})

const PAGE = 384 * 1024

function fakeHandle(file: { bytes: Buffer }, readSizes: number[]): FileHandle {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the range read only calls stat() and read().
  return {
    stat: async () => ({ isFile: () => true, size: file.bytes.byteLength }),
    read: async (buffer: Buffer, _offset: number, length: number, position: number) => {
      readSizes.push(length)
      const bytesRead = file.bytes.copy(buffer, 0, position, position + length)
      return { bytesRead, buffer }
    }
  } as unknown as FileHandle
}

async function pinnedGrant(bytes: Buffer): Promise<TerminalFileGrant> {
  return {
    id: 'grant-1',
    worktreeId: 'wt-1',
    absolutePath: '/tmp/out.bin',
    provider: 'local',
    expiresAt: Number.MAX_SAFE_INTEGER,
    // Why: null stat identity models a same-size swap that stat cannot see.
    statIdentity: null,
    ...(await hashTerminalArtifactContent(bytes))
  }
}

it('uses the drive path for WSL UNC grant I/O while checking its canonical UNC identity', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'orca-wsl-artifact-'))
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  try {
    const file = join(folder, 'notes.txt')
    await writeFile(file, 'original')
    driveFixture.path = file
    driveFixture.realPath = driveFile
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })

    const artifact = await statLocalTerminalArtifact(uncFile)
    expect(artifact.stats.size).toBe(8)
    const grant = {
      ...(await pinnedGrant(Buffer.from('original'))),
      absolutePath: uncFile
    }
    const handle = await openLocalTerminalArtifactGrant(grant, constants.O_RDONLY)
    try {
      expect(await handle.readFile('utf8')).toBe('original')
    } finally {
      await handle.close()
    }

    driveFixture.realPath = 'D:\\redirected\\notes.txt'
    await expect(openLocalTerminalArtifactGrant(grant, constants.O_RDONLY)).rejects.toThrow(
      'terminal_file_grant_stale'
    )
  } finally {
    driveFixture.path = undefined
    driveFixture.realPath = undefined
    Object.defineProperty(process, 'platform', platform)
    await rm(folder, { recursive: true, force: true })
  }
})

describe('readLocalTerminalArtifactRangeFromHandle', () => {
  it('rejects the first page read after a same-size swap, not just the EOF page', async () => {
    const original = Buffer.alloc(PAGE * 3, 0x01)
    const file = { bytes: original }
    const grant = await pinnedGrant(original)
    const read = (offset: number) =>
      readLocalTerminalArtifactRangeFromHandle(fakeHandle(file, []), grant, offset, PAGE)

    await read(0)
    file.bytes = Buffer.alloc(original.byteLength, 0x02)

    await expect(read(PAGE)).rejects.toThrow('terminal_file_grant_stale')
  })

  it('rejects a page when the file size no longer matches the grant', async () => {
    const original = Buffer.alloc(PAGE, 0x03)
    const file = { bytes: Buffer.concat([original, Buffer.from('x')]) }
    const grant = await pinnedGrant(original)
    await expect(
      readLocalTerminalArtifactRangeFromHandle(fakeHandle(file, []), grant, 0, PAGE)
    ).rejects.toThrow('terminal_file_grant_stale')
  })
})
