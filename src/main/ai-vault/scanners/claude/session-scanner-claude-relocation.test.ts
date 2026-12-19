import { mkdtemp, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { scanAiVaultSessions } from '../../session-scanner'
import {
  isolatedScanRoots,
  writeJsonlFile
} from '../../scanner-fixtures/session-scanner-test-fixtures'

it('resumes a moved Claude transcript in its new project, even if a later shell directory has the same encoding', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-relocation-'))
  try {
    const roots = isolatedScanRoots(root)
    const user = {
      type: 'user',
      cwd: '/repo',
      timestamp: '2026-09-01T10:00:00.000Z',
      message: { role: 'user', content: 'hello' }
    }
    await writeJsonlFile(join(roots.claudeProjectsDir, '-repo-app', 'moved.jsonl'), [
      user,
      { ...user, cwd: '/repo/app' },
      { ...user, cwd: '/repo/app/config' },
      { ...user, cwd: '/repo-app' }
    ])
    await writeJsonlFile(join(roots.claudeProjectsDir, '-other', 'recent.jsonl'), [
      { ...user, cwd: '/other', timestamp: '2026-09-03T10:00:00.000Z' }
    ])
    const { sessions } = await scanAiVaultSessions({
      ...roots,
      platform: 'linux',
      limit: 1,
      scopePaths: ['/repo/app']
    })
    expect(sessions.find((session) => session.sessionId === 'moved')).toMatchObject({
      cwd: '/repo/app',
      resumeCommand: "cd '/repo/app' && claude --resume 'moved'"
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('finds an older project session when the newest transcript shares its encoded directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-shared-'))
  try {
    const roots = isolatedScanRoots(root)
    const project = join(roots.claudeProjectsDir, '-repo-app')
    const user = {
      type: 'user',
      timestamp: '2026-09-01T10:00:00.000Z',
      message: { role: 'user', content: 'hello' }
    }
    const newer = join(project, 'newer.jsonl')
    await writeJsonlFile(newer, [
      { ...user, cwd: '/repo-app', timestamp: '2026-09-02T10:00:00.000Z' }
    ])
    await utimes(newer, 1766000000, 1766000000)
    const scan = () =>
      scanAiVaultSessions({
        ...roots,
        platform: 'linux',
        limit: 1,
        scopePaths: ['/repo']
      })
    await scan()
    const older = join(project, 'older.jsonl')
    await writeJsonlFile(older, [{ ...user, cwd: '/repo/app' }])
    await utimes(older, 1765000000, 1765000000)
    const { sessions } = await scan()
    expect(sessions.find((session) => session.sessionId === 'older')?.cwd).toBe('/repo/app')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
