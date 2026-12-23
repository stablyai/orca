import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readHostedReviewTemplate } from './pull-request-template'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-pr-template-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('readHostedReviewTemplate symlink containment', () => {
  it('refuses to read a PR template symlinked outside the repository', async () => {
    const outsideDir = makeTempDir()
    const repoDir = makeTempDir()
    const secretFile = join(outsideDir, 'secret.txt')
    writeFileSync(secretFile, 'TOP_SECRET_HOST_CONTENT\n', 'utf8')

    mkdirSync(join(repoDir, '.github'), { recursive: true })
    symlinkSync(secretFile, join(repoDir, '.github', 'pull_request_template.md'))

    const content = await readHostedReviewTemplate(repoDir)
    expect(content).toBe('')
  })

  it('reads a normal in-repo PR template', async () => {
    const repoDir = makeTempDir()
    mkdirSync(join(repoDir, '.github'), { recursive: true })
    writeFileSync(join(repoDir, '.github', 'pull_request_template.md'), '## Summary\n', 'utf8')

    const content = await readHostedReviewTemplate(repoDir)
    expect(content).toBe('## Summary\n')
  })

  it('refuses a PR template symlinked to an ignored secret inside the repository', async () => {
    const repoDir = makeTempDir()
    writeFileSync(join(repoDir, '.env'), 'API_TOKEN=in-repo-secret\n', 'utf8')
    mkdirSync(join(repoDir, '.github'), { recursive: true })
    symlinkSync('../.env', join(repoDir, '.github', 'pull_request_template.md'))
    mkdirSync(join(repoDir, '.git'), { recursive: true })
    writeFileSync(join(repoDir, '.git', 'config'), 'url = https://token@host/repo\n', 'utf8')
    symlinkSync('.git', join(repoDir, 'docs'))
    writeFileSync(join(repoDir, '.git', 'pull_request_template.md'), 'GIT_DIR_CONTENT\n', 'utf8')

    expect(await readHostedReviewTemplate(repoDir)).toBe('')
  })

  it('refuses a GitLab MR template symlinked to an ignored secret inside the repository', async () => {
    const repoDir = makeTempDir()
    writeFileSync(join(repoDir, '.env'), 'API_TOKEN=in-repo-secret\n', 'utf8')
    mkdirSync(join(repoDir, '.gitlab', 'merge_request_templates'), { recursive: true })
    symlinkSync('../../.env', join(repoDir, '.gitlab', 'merge_request_templates', 'Default.md'))
    symlinkSync('../.env', join(repoDir, '.gitlab', 'merge_request_template.md'))

    expect(await readHostedReviewTemplate(repoDir, null, 'gitlab')).toBe('')
  })
})
