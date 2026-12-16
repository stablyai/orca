import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { isolatedScanRoots } from '../../scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../../session-scanner'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-openclaude-'))
})

afterEach(() => rm(root, { recursive: true, force: true }))

it('lists OpenClaude transcripts as OpenClaude sessions, not Claude ones', async () => {
  const roots = isolatedScanRoots(root)
  const bucket = join(roots.openclaudeProjectsDir, '-tmp-openclaude')
  await mkdir(bucket, { recursive: true })
  await writeFile(
    join(bucket, 'openclaude-session.jsonl'),
    `${JSON.stringify({
      type: 'user',
      sessionId: 'openclaude-session',
      timestamp: '2026-05-01T10:00:00.000Z',
      cwd: '/tmp/openclaude',
      message: { role: 'user', content: 'OpenClaude title' }
    })}\n`
  )

  const result = await scanAiVaultSessions({ ...roots, platform: 'darwin', limit: 20 })

  expect(result.sessions).toEqual([
    expect.objectContaining({
      agent: 'openclaude',
      sessionId: 'openclaude-session',
      title: 'OpenClaude title',
      resumeCommand: "cd '/tmp/openclaude' && openclaude --resume 'openclaude-session'"
    })
  ])
})
