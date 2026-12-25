import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getStagedCommitContext } from './staged-commit-context'

const TEST_GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test User',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test User',
  GIT_COMMITTER_EMAIL: 'test@example.com'
}

describe('getStagedCommitContext commitHistory against real git', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    for (const dir of tempPaths.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function createRepo() {
    const repoPath = mkdtempSync(join(tmpdir(), 'orca-staged-commit-context-'))
    tempPaths.push(repoPath)
    // Why: keep the user's global/system config (hooksPath, signing) out of this repo.
    const env = {
      ...TEST_GIT_ENV,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: join(repoPath, 'no-global-git-config')
    }
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], {
        cwd: repoPath,
        encoding: 'utf8',
        env,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    git('init')
    git('symbolic-ref', 'HEAD', 'refs/heads/main')
    const stageFile = (name: string, content: string) => {
      writeFileSync(join(repoPath, name), content, 'utf8')
      git('add', name)
    }
    const commitFile = (name: string, content: string, message: string) => {
      stageFile(name, content)
      execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-F', '-'], {
        cwd: repoPath,
        encoding: 'utf8',
        env,
        input: message
      })
    }
    return { repoPath, git, stageFile, commitFile }
  }

  it('reads newest-first multi-line commit messages only when the template uses {commitHistory}', async () => {
    const { repoPath, stageFile, commitFile } = createRepo()
    commitFile('a.txt', 'v1\n', 'feat: initial commit\n')
    commitFile(
      'b.txt',
      'v2\n',
      'fix(parser): preserve body lines\n\nHandles --- and {stagedPatch} inside bodies.\n\nCo-authored-by: Example <example@example.com>\n'
    )
    stageFile('c.txt', 'staged\n')

    const withHistory = await getStagedCommitContext(repoPath, {
      commandInputTemplate: '{basePrompt}\n\n{commitHistory}'
    })
    expect(withHistory).toMatchObject({
      branch: 'main',
      stagedSummary: 'A\tc.txt',
      commitHistory:
        'fix(parser): preserve body lines\n\nHandles --- and {stagedPatch} inside bodies.\n\nCo-authored-by: Example <example@example.com>\n\n---\n\nfeat: initial commit'
    })

    const withoutTemplate = await getStagedCommitContext(repoPath)
    expect(withoutTemplate?.commitHistory).toBeUndefined()

    const withoutVar = await getStagedCommitContext(repoPath, {
      commandInputTemplate: '{basePrompt}'
    })
    expect(withoutVar?.commitHistory).toBeUndefined()
  })

  it('returns empty commitHistory for an empty repo with no commits yet', async () => {
    const { repoPath, stageFile } = createRepo()
    stageFile('first.txt', 'hello\n')

    const context = await getStagedCommitContext(repoPath, {
      commandInputTemplate: '{commitHistory}'
    })
    expect(context).toMatchObject({
      branch: 'main',
      stagedSummary: 'A\tfirst.txt',
      commitHistory: ''
    })
  })

  it('reads history from HEAD when detached', async () => {
    const { repoPath, git, stageFile, commitFile } = createRepo()
    commitFile('a.txt', 'v1\n', 'feat: base commit\n')
    const baseSha = git('rev-parse', 'HEAD').trim()
    commitFile('b.txt', 'v2\n', 'feat: tip on main\n')
    git('checkout', '--detach', baseSha)
    stageFile('c.txt', 'detached change\n')

    const context = await getStagedCommitContext(repoPath, {
      commandInputTemplate: '{commitHistory}'
    })
    expect(context).toMatchObject({
      branch: null,
      stagedSummary: 'A\tc.txt',
      commitHistory: 'feat: base commit'
    })
  })

  it('falls back to empty commitHistory when git log exceeds maxBuffer', async () => {
    const { repoPath, stageFile, commitFile } = createRepo()
    commitFile('a.txt', 'v1\n', `chore: huge release\n\n${'x'.repeat(1_100_000)}\n`)
    stageFile('b.txt', 'next\n')

    const context = await getStagedCommitContext(repoPath, {
      commandInputTemplate: '{commitHistory}'
    })
    expect(context).toMatchObject({
      branch: 'main',
      stagedSummary: 'A\tb.txt',
      commitHistory: ''
    })
  })
})
