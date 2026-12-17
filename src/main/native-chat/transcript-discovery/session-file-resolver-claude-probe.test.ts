import type * as fsPromises from 'node:fs/promises'
import { chmod, lstat, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { findClaudeSessionFile } from './session-file-resolver-claude-probe'

vi.mock('node:fs/promises', { spy: true })
const actualFs = await vi.importActual<typeof fsPromises>('node:fs/promises')

const roots: string[] = []
const restoreModes: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const dir of restoreModes.splice(0)) {
    await chmod(dir, 0o700).catch(() => undefined)
  }
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code })
}

async function createProjectsFixture() {
  const projectsDir = await mkdtemp(join(tmpdir(), 'claude-probe-'))
  roots.push(projectsDir)
  const lockedBucket = join(projectsDir, '-aaa-root-owned')
  const readableBucket = join(projectsDir, '-zzz-work-repo')
  const transcriptPath = join(readableBucket, 'saved.jsonl')
  await mkdir(lockedBucket)
  await mkdir(readableBucket)
  await writeFile(transcriptPath, '{}\n')
  return { projectsDir, lockedBucket, transcriptPath }
}

it('skips unreadable child buckets (EACCES and EPERM) under strictErrors while finding sibling transcripts', async () => {
  const { projectsDir, lockedBucket, transcriptPath } = await createProjectsFixture()

  for (const code of ['EACCES', 'EPERM'] as const) {
    vi.mocked(lstat).mockImplementation(async (target, options) => {
      if (String(target).startsWith(lockedBucket)) {
        throw errno(code)
      }
      return actualFs.lstat(target, options)
    })

    // Hint hits the unreadable bucket first; fallback scans all buckets including it.
    await expect(
      findClaudeSessionFile(projectsDir, 'saved', { cwd: '/aaa/root/owned', strictErrors: true })
    ).resolves.toBe(transcriptPath)
    await expect(
      findClaudeSessionFile(projectsDir, 'unsaved', { cwd: '/elsewhere', strictErrors: true })
    ).resolves.toBeNull()
  }
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'skips a real chmod 000 bucket under strictErrors',
  async () => {
    const { projectsDir, lockedBucket, transcriptPath } = await createProjectsFixture()
    await chmod(lockedBucket, 0o000)
    restoreModes.push(lockedBucket)

    await expect(
      findClaudeSessionFile(projectsDir, 'saved', { cwd: '/aaa/root/owned', strictErrors: true })
    ).resolves.toBe(transcriptPath)
    await expect(
      findClaudeSessionFile(projectsDir, 'unsaved', { cwd: '/elsewhere', strictErrors: true })
    ).resolves.toBeNull()
  }
)

it('still throws on bucket EIO and root projectsDir EACCES under strictErrors', async () => {
  const { projectsDir, lockedBucket } = await createProjectsFixture()
  vi.mocked(lstat).mockImplementation(async (target, options) => {
    if (String(target).startsWith(lockedBucket)) {
      throw errno('EIO')
    }
    return actualFs.lstat(target, options)
  })
  await expect(
    findClaudeSessionFile(projectsDir, 'unsaved', { cwd: '/elsewhere', strictErrors: true })
  ).rejects.toMatchObject({ code: 'EIO' })

  vi.mocked(lstat).mockRestore()
  vi.mocked(readdir).mockRejectedValueOnce(errno('EACCES'))
  await expect(
    findClaudeSessionFile(projectsDir, 'saved', { cwd: '/elsewhere', strictErrors: true })
  ).rejects.toMatchObject({ code: 'EACCES' })
})
