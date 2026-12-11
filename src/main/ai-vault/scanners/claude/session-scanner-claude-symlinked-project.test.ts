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
  it('lists each linked folder once, in the full scan and the workspace pass', async () => {
    const { root, roots } = await setup('orca-ai-vault-linked-')
    const store = join(root, 'elsewhere', 'work-sessions')
    await writeClaudeSession(store, 'linked', '/Users/ada/work', '2026-05-01T10:00:00.000Z')
    // One folder under two names in one root, and under the same name in a second root.
    await linkDir(store, join(roots.claudeProjectsDir, '-Users-ada-work'))
    await linkDir(store, join(roots.claudeProjectsDir, '-Users-ada-alias-work'))
    const profileProjectsDir = join(root, 'profile-claude-projects')
    await mkdir(profileProjectsDir, { recursive: true })
    await linkDir(store, join(profileProjectsDir, '-Users-ada-work'))
    // A link to a folder the root already holds, under another name.
    const sibling = join(roots.claudeProjectsDir, '-Users-ada-archive-active')
    await writeClaudeSession(
      sibling,
      'sibling',
      '/Users/ada/work/active',
      '2026-05-02T10:00:00.000Z'
    )
    await linkDir(sibling, join(roots.claudeProjectsDir, '-Users-ada-work-active'))
    const options = {
      ...roots,
      claudeProfileProjectsDirs: [profileProjectsDir],
      platform: 'darwin' as const,
      limit: 50
    }

    const full = await scanAiVaultSessions(options)
    const scoped = await scanAiVaultSessions({
      ...options,
      scopePaths: ['/Users/ada/work'],
      scopeOnly: true
    })

    // The two names in one root list the folder under the first by name; the root's own child keeps its path.
    const expected = [
      join(roots.claudeProjectsDir, '-Users-ada-alias-work', 'linked.jsonl'),
      join(sibling, 'sibling.jsonl')
    ]
    const files = (result: typeof full) => result.sessions.map((session) => session.filePath).sort()
    expect(files(full)).toEqual(expected)
    expect(files(scoped)).toEqual(expected)
  })
})
