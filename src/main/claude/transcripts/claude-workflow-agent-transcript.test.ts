import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { findClaudeWorkflowAgentTranscript } from './claude-workflow-agent-transcript'

let root = ''
afterEach(() => rm(root, { recursive: true, force: true }))

it('finds an agent only among its own session’s workflow runs', async () => {
  root = await mkdtemp(join(tmpdir(), 'workflow-agent-'))
  const session = join(root, 'session-1.jsonl')
  const run = join(root, 'session-1', 'subagents', 'workflows', 'wf_1')
  const other = join(root, 'session-2', 'subagents', 'workflows', 'wf_2')
  await mkdir(run, { recursive: true })
  await mkdir(other, { recursive: true })
  await writeFile(join(run, 'agent-abc.jsonl'), '')
  await writeFile(join(other, 'agent-xyz.jsonl'), '')
  await mkdir(join(run, 'agent-up'))
  await writeFile(join(root, 'secret.jsonl'), '')
  if (process.platform !== 'win32') {
    await symlink(join(root, 'secret.jsonl'), join(run, 'agent-link.jsonl'))
    await symlink(other, join(run, '..', 'wf_link'))
  }

  expect(await findClaudeWorkflowAgentTranscript(session, 'abc')).toBe(join(run, 'agent-abc.jsonl'))
  expect(await findClaudeWorkflowAgentTranscript(session, 'xyz')).toBeNull()
  expect(await findClaudeWorkflowAgentTranscript(session, 'link')).toBeNull()
  expect(await findClaudeWorkflowAgentTranscript(session, 'up/../../../../../secret')).toBeNull()
})
