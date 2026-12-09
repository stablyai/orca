import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CLAUDE_CLI_CONVERSATIONS } from '../../claude/claude-cli-conversations'
import { findClaudeSessionFile } from './session-file-resolver-claude-probe'

let root: string | null = null

afterEach(async () => {
  if (root) {
    await rm(root, { recursive: true, force: true })
    root = null
  }
})

describe('resuming a Claude session from a project folder linked into the projects folder', () => {
  it('finds the transcript and admits it under the account store', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-claude-linked-resume-')))
    const projectsDir = join(root, '.claude', 'projects')
    const store = join(root, 'nas', 'shared-project-sessions')
    const sessionId = '8f0c7a52-3b1e-4d6a-9c2f-5e4b3a2d1c0f'
    await mkdir(projectsDir, { recursive: true })
    await mkdir(store, { recursive: true })
    await writeFile(join(store, `${sessionId}.jsonl`), '{}\n')
    // Junctions need no admin rights on Windows.
    await symlink(
      store,
      join(projectsDir, '-Users-ada-shared-project'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    const transcript = join(projectsDir, '-Users-ada-shared-project', `${sessionId}.jsonl`)

    expect(await findClaudeSessionFile(projectsDir, sessionId, {})).toBe(transcript)
    expect(
      await findClaudeSessionFile(projectsDir, sessionId, { cwd: '/Users/ada/shared-project' })
    ).toBe(transcript)
    expect(
      await CLAUDE_CLI_CONVERSATIONS.transcriptImport?.admitTranscriptPath({
        store: projectsDir,
        transcriptPath: transcript
      })
    ).toBe(transcript)
  })
})
