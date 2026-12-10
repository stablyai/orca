import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { scanAiVaultSessions } from '../../session-scanner'
import { isolatedScanRoots, jsonLines } from '../../scanner-fixtures/session-scanner-test-fixtures'

let tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })))
  tempRoots = []
})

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
    await linkDir(store, join(roots.claudeProjectsDir, '-Users-ada-shared-project'))
    await writeClaudeSession(
      join(roots.claudeProjectsDir, '-Users-ada-plain'),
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

  it('lists a linked project folder through the workspace pass once the recency cap is spent', async () => {
    const { root, roots } = await setup('orca-ai-vault-linked-scope-')
    const cwd = '/Users/ada/shared-project'
    const store = join(root, 'elsewhere', 'shared-project-sessions')
    await writeClaudeSession(store, 'linked-session', cwd, '2026-05-01T10:00:00.000Z')
    await linkDir(store, join(roots.claudeProjectsDir, '-Users-ada-shared-project'))
    // Exhaust the recency cap so only scoped discovery can find the linked project.
    await writeClaudeSession(
      join(roots.claudeProjectsDir, '-Users-ada-other'),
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
    await linkDir(store, join(roots.claudeProjectsDir, '-Users-ada-shared-project'))
    await linkDir(store, join(profileProjectsDir, '-Users-ada-shared-project'))

    const result = await scanAiVaultSessions({
      ...roots,
      claudeProfileProjectsDirs: [profileProjectsDir],
      platform: 'darwin',
      limit: 50
    })

    expect(result.sessions.map((session) => session.sessionId)).toEqual(['linked-once'])
  })

  // Two names for one folder: the recency pass and the workspace pass must pick the same one.
  it('lists a workspace session whose link points at a sibling folder with another name', async () => {
    const { roots } = await setup('orca-ai-vault-linked-sibling-')
    const cwd = '/Users/ada/work/active'
    const sibling = join(roots.claudeProjectsDir, '-Users-ada-archive-active')
    await writeClaudeSession(sibling, 'sibling-session', cwd, '2026-05-01T10:00:00.000Z')
    await linkDir(sibling, join(roots.claudeProjectsDir, '-Users-ada-work-active'))

    const result = await scanAiVaultSessions({
      ...roots,
      platform: 'darwin',
      limit: 50,
      scopePaths: [cwd],
      scopeOnly: true
    })

    expect(result.sessions.map((session) => session.sessionId)).toEqual(['sibling-session'])
  })

  // One folder linked under two workspace names must still give one row.
  it('lists a session once when one root links its folder under two names', async () => {
    const { root, roots } = await setup('orca-ai-vault-linked-two-names-')
    const cwd = '/Users/ada/work'
    const store = join(root, 'elsewhere', 'work-sessions')
    await writeClaudeSession(store, 'two-names', cwd, '2026-05-01T10:00:00.000Z')
    await linkDir(store, join(roots.claudeProjectsDir, '-Users-ada-work'))
    // Sorts first, so the workspace pass must list the folder under this name, not its own.
    await linkDir(store, join(roots.claudeProjectsDir, '-Users-ada-alias-work'))

    const full = await scanAiVaultSessions({ ...roots, platform: 'darwin', limit: 50 })
    const scoped = await scanAiVaultSessions({
      ...roots,
      platform: 'darwin',
      limit: 50,
      scopePaths: [cwd],
      scopeOnly: true
    })

    expect(full.sessions.map((session) => session.sessionId)).toEqual(['two-names'])
    expect(scoped.sessions.map((session) => session.filePath)).toEqual(
      full.sessions.map((session) => session.filePath)
    )

    // With the recency cap spent, only the workspace pass can still find it.
    await writeClaudeSession(
      join(roots.claudeProjectsDir, '-Users-ada-other'),
      'recent-session',
      '/Users/ada/other',
      '2026-06-01T10:00:00.000Z'
    )
    const capped = await scanAiVaultSessions({
      ...roots,
      platform: 'darwin',
      limit: 1,
      scopePaths: [cwd]
    })
    expect(
      capped.sessions.filter((session) => session.sessionId === 'two-names').map((s) => s.filePath)
    ).toEqual(full.sessions.map((session) => session.filePath))
  })

  it('ignores a link back to the projects folder itself', async () => {
    const { roots } = await setup('orca-ai-vault-linked-self-')
    await writeClaudeSession(
      roots.claudeProjectsDir,
      'root-session',
      '/Users/ada/work',
      '2026-05-01T10:00:00.000Z'
    )
    await linkDir(roots.claudeProjectsDir, join(roots.claudeProjectsDir, '-Users-ada-loop'))

    const result = await scanAiVaultSessions({ ...roots, platform: 'darwin', limit: 50 })

    expect(result.sessions.map((session) => session.sessionId)).toEqual(['root-session'])
  })

  it('lists a linked folder that sits deeper inside the projects folder', async () => {
    const { roots } = await setup('orca-ai-vault-linked-nested-')
    const nested = join(roots.claudeProjectsDir, 'archive', '2025')
    await writeClaudeSession(
      nested,
      'archived-session',
      '/Users/ada/old',
      '2025-05-01T10:00:00.000Z'
    )
    await linkDir(nested, join(roots.claudeProjectsDir, '-Users-ada-old'))

    const result = await scanAiVaultSessions({ ...roots, platform: 'darwin', limit: 50 })

    expect(result.sessions.map((session) => session.sessionId)).toEqual(['archived-session'])
  })
})
