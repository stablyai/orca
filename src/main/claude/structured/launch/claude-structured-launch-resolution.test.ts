import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { encodeClaudeProjectPaths } from '../../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { resolveClaudeLaunchPartFixture } from './claude-structured-launch-part.test-fixture'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

it('resumes the transcript a chat wrote before its first turn committed a handle', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-first-turn-resume-'))
  roots.push(root)
  const accountHome = join(root, 'claude-home')
  const repo = join(root, 'repo')
  const providerSessionId = '5cb2acdc-b8f7-42d0-a39f-296b59100b52'
  const link = join(root, 'repo-link')
  mkdirSync(repo)
  symlinkSync(repo, link, 'junction')
  // Claude files the transcript under realpath(cwd), which differs from a symlinked or macOS /var launch path.
  const bucket = join(
    accountHome,
    'projects',
    encodeClaudeProjectPaths(realpathSync.native(repo))[0]
  )
  mkdirSync(bucket, { recursive: true })
  writeFileSync(join(bucket, `${providerSessionId}.jsonl`), '{}\n')
  const record = {
    ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'sess-first-turn-crash' })),
    provider: 'claude',
    providerHandleChain: [],
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: accountHome }
  }

  for (const cwd of [repo, link]) {
    const { launch } = await resolveClaudeLaunchPartFixture(record, { cwd, providerHandle: null })
    expect(launch.options.resume).toBe(providerSessionId)
    expect(launch.options.sessionId).toBeUndefined()
  }
})
