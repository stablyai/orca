import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { scanAiVaultSessions } from '../../session-scanner'
import { resetProjectDirCwdCacheForTests } from '../../scope/session-scanner-scope-discovery'
import { isolatedScanRoots, jsonLines } from '../../scanner-fixtures/session-scanner-test-fixtures'

let tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })))
  tempRoots = []
  resetProjectDirCwdCacheForTests()
})

function claudeProjectDirName(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-')
}

async function writeClaudeSession(dir: string, sessionId: string, cwd: string, timestamp: string) {
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, `${sessionId}.jsonl`),
    jsonLines([
      {
        type: 'user',
        sessionId,
        timestamp,
        cwd,
        gitBranch: 'main',
        message: { role: 'user', content: sessionId }
      }
    ])
  )
}

async function setup(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix))
  tempRoots.push(root)
  const roots = isolatedScanRoots(root)
  await mkdir(roots.claudeProjectsDir, { recursive: true })
  return { root, roots }
}

// Junctions need no admin rights on Windows, which is also what users there link with.
function linkDir(target: string, path: string): Promise<void> {
  return symlink(target, path, process.platform === 'win32' ? 'junction' : 'dir')
}

describe('scanAiVaultSessions — Claude project folders that are symlinks', () => {
  // Users keep a project's transcripts elsewhere (a NAS share, a synced folder) and link it in.
  it('lists sessions from a linked project folder in a full scan', async () => {
    const { root, roots } = await setup('orca-ai-vault-linked-full-')
    const cwd = '/Users/ada/shared-project'
    const store = join(root, 'elsewhere', 'shared-project-sessions')
    await writeClaudeSession(store, 'linked-session', cwd, '2026-05-01T10:00:00.000Z')
    await linkDir(store, join(roots.claudeProjectsDir, claudeProjectDirName(cwd)))
    await writeClaudeSession(
      join(roots.claudeProjectsDir, claudeProjectDirName('/Users/ada/plain')),
      'plain-session',
      '/Users/ada/plain',
      '2026-05-02T10:00:00.000Z'
    )

    const result = await scanAiVaultSessions({ ...roots, platform: 'darwin', limit: 50 })

    expect(result.sessions.map((session) => session.sessionId).sort()).toEqual([
      'linked-session',
      'plain-session'
    ])
  })

  it('lists sessions from a linked project folder in a workspace-scoped scan', async () => {
    const { root, roots } = await setup('orca-ai-vault-linked-scope-')
    const cwd = '/Users/ada/shared-project'
    const store = join(root, 'elsewhere', 'shared-project-sessions')
    await writeClaudeSession(store, 'linked-session', cwd, '2026-05-01T10:00:00.000Z')
    await linkDir(store, join(roots.claudeProjectsDir, claudeProjectDirName(cwd)))
    // Exhaust the recency cap so only scoped discovery can find the linked project.
    await writeClaudeSession(
      join(roots.claudeProjectsDir, claudeProjectDirName('/Users/ada/other')),
      'recent-session',
      '/Users/ada/other',
      '2026-06-01T10:00:00.000Z'
    )

    const result = await scanAiVaultSessions({
      ...roots,
      platform: 'darwin',
      limit: 1,
      scopePaths: [cwd]
    })

    expect(result.sessions.map((session) => session.sessionId)).toContain('linked-session')
  })

  it('lists a session once when two Claude roots link to the same folder', async () => {
    const { root, roots } = await setup('orca-ai-vault-linked-roots-')
    const cwd = '/Users/ada/shared-project'
    const store = join(root, 'elsewhere', 'shared-project-sessions')
    await writeClaudeSession(store, 'linked-once', cwd, '2026-05-01T10:00:00.000Z')
    const profileProjectsDir = join(root, 'profile-claude-projects')
    await mkdir(profileProjectsDir, { recursive: true })
    await linkDir(store, join(roots.claudeProjectsDir, claudeProjectDirName(cwd)))
    await linkDir(store, join(profileProjectsDir, claudeProjectDirName(cwd)))

    const result = await scanAiVaultSessions({
      ...roots,
      claudeProfileProjectsDirs: [profileProjectsDir],
      platform: 'darwin',
      limit: 50
    })

    expect(result.sessions.map((session) => session.sessionId)).toEqual(['linked-once'])
  })
})
