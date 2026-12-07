import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { gitSpawn } from './git-spawn'

let repo: string | null = null

afterEach(() => {
  vi.unstubAllEnvs()
  if (repo) {
    rmSync(repo, { recursive: true, force: true })
    repo = null
  }
})

// A hook is repo content an agent can plant; it runs as a child of Orca's own Git (#44365).
it.skipIf(process.platform === 'win32')(
  "keeps Orca's forge credentials from a Git hook Orca's own commit runs",
  async () => {
    repo = mkdtempSync(join(tmpdir(), 'orca-git-hook-env-'))
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: repo!, stdio: 'ignore' })
    }
    git('init', '-q')
    git('config', 'user.email', 'test@example.test')
    git('config', 'user.name', 'Test')
    git('config', 'commit.gpgsign', 'false')
    // A global core.hooksPath would skip the fixture hook and fail for the wrong reason.
    git('config', 'core.hooksPath', '.git/hooks')
    const seen = join(repo, 'seen.txt')
    const hook = join(repo, '.git', 'hooks', 'pre-commit')
    writeFileSync(
      hook,
      `#!/bin/sh\nprintf '%s|%s|%s' "$ORCA_AZURE_DEVOPS_TOKEN" "$ORCA_GITEA_TOKEN" "$ORCA_HOOK_PROBE" > '${seen}'\n`
    )
    chmodSync(hook, 0o755)
    vi.stubEnv('ORCA_AZURE_DEVOPS_TOKEN', 'ado-secret')
    vi.stubEnv('ORCA_GITEA_TOKEN', 'gitea-secret')
    vi.stubEnv('ORCA_HOOK_PROBE', 'reached')

    const child = gitSpawn(['commit', '--allow-empty', '-q', '-m', 'probe'], {
      cwd: repo,
      stdio: 'ignore'
    })
    const [code] = await once(child, 'exit')

    expect(code).toBe(0)
    expect(readFileSync(seen, 'utf8')).toBe('||reached')
  }
)
