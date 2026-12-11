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
  it('finds and admits the transcript, but not one a deeper link points elsewhere', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-claude-linked-resume-')))
    const projectsDir = join(root, '.claude', 'projects')
    const store = join(root, 'nas', 'shared-project-sessions')
    const outside = join(root, 'outside')
    const sessionId = '8f0c7a52-3b1e-4d6a-9c2f-5e4b3a2d1c0f'
    await mkdir(projectsDir, { recursive: true })
    await mkdir(store, { recursive: true })
    await mkdir(outside, { recursive: true })
    await writeFile(join(store, `${sessionId}.jsonl`), '{}\n')
    await writeFile(join(outside, 'secret.jsonl'), '{}\n')
    // Junctions need no admin rights on Windows.
    const type = process.platform === 'win32' ? 'junction' : 'dir'
    await symlink(store, join(projectsDir, '-Users-ada-shared-project'), type)
    await symlink(outside, join(store, 'escape'), type)
    const linked = join(projectsDir, '-Users-ada-shared-project')
    const transcript = join(linked, `${sessionId}.jsonl`)
    const admit = (transcriptPath: string) =>
      CLAUDE_CLI_CONVERSATIONS.transcriptImport?.admitTranscriptPath({
        store: projectsDir,
        transcriptPath
      })

    expect(await findClaudeSessionFile(projectsDir, sessionId, {})).toBe(transcript)
    expect(await admit(transcript)).toBe(transcript)
    expect(await admit(join(linked, 'escape', 'secret.jsonl'))).toBeNull()
  })
})
