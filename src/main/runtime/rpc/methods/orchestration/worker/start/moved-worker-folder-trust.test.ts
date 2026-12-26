import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { trustMovedWorkerFolder } from './moved-worker-folder-trust'

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

// A moved Claude worker resumes unattended; its lent login's folder must already trust the worktree.
it('trusts the resume worktree in the Claude folder the resume runs under', async () => {
  const root = mkdtempSync(join(tmpdir(), 'moved-trust-'))
  dirs.push(root)
  const lentHome = join(root, 'ci-pool-home')
  const worktree = join(root, 'build-box-1', 'resume-ctx_1')
  mkdirSync(lentHome)

  await trustMovedWorkerFolder({
    agent: 'claude',
    worktreeId: `repo1::${worktree}`,
    accountEnv: { ORCA_LAUNCH_CLAUDE_CONFIG_DIR: lentHome },
    store: { getRepo: () => undefined, getSettings: () => ({}) }
  })

  const config = JSON.parse(readFileSync(join(lentHome, '.claude.json'), 'utf8'))
  expect(config.projects[worktree]).toMatchObject({ hasTrustDialogAccepted: true })
})
