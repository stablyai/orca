import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { findClaudeSessionFile } from './session-file-resolver-claude-probe'

vi.mock('../transcript-filesystem/wsl-transcript-fs-access', { spy: true })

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
