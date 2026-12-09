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
      await CLAUDE_CLI_CONVERSATIONS.transcriptImport?.admitTranscriptPath({
        store: projectsDir,
        transcriptPath: transcript
      })
    ).toBe(transcript)
  })

  // A copy of the same session elsewhere must not win over the folder the cwd names.
  it('prefers the linked folder the cwd names over another folder with the same session', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-claude-linked-hint-')))
    const projectsDir = join(root, '.claude', 'projects')
    const store = join(root, 'nas', 'shared-project-sessions')
    const sessionId = '8f0c7a52-3b1e-4d6a-9c2f-5e4b3a2d1c0f'
    await mkdir(join(projectsDir, '-A'), { recursive: true })
    await mkdir(store, { recursive: true })
    await writeFile(join(projectsDir, '-A', `${sessionId}.jsonl`), '{}\n')
    await writeFile(join(store, `${sessionId}.jsonl`), '{}\n')
    await symlink(
      store,
      join(projectsDir, '-Users-ada-shared-project'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    expect(
      await findClaudeSessionFile(projectsDir, sessionId, { cwd: '/Users/ada/shared-project' })
    ).toBe(join(projectsDir, '-Users-ada-shared-project', `${sessionId}.jsonl`))
  })

  // Copy and rewind try each Claude account in turn, so a broken link in one must not stop the next.
  it.skipIf(process.platform === 'win32')(
    'treats an unreadable linked folder as a miss under strict errors',
    async () => {
      root = await realpath(await mkdtemp(join(tmpdir(), 'orca-claude-linked-loop-')))
      const projectsDir = join(root, '.claude', 'projects')
      await mkdir(projectsDir, { recursive: true })
      const loop = join(projectsDir, '-Users-ada-loop')
      await symlink(loop, loop)

      expect(
        await findClaudeSessionFile(projectsDir, '8f0c7a52-3b1e-4d6a-9c2f-5e4b3a2d1c0f', {
          strictErrors: true
        })
      ).toBeNull()
    }
  )

  it('does not admit a transcript that a deeper link inside the folder points elsewhere', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-claude-linked-escape-')))
    const projectsDir = join(root, '.claude', 'projects')
    const store = join(root, 'nas', 'shared-project-sessions')
    const outside = join(root, 'outside')
    await mkdir(projectsDir, { recursive: true })
    await mkdir(store, { recursive: true })
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, 'secret.jsonl'), '{}\n')
    const type = process.platform === 'win32' ? 'junction' : 'dir'
    await symlink(store, join(projectsDir, '-Users-ada-shared-project'), type)
    await symlink(outside, join(store, 'escape'), type)

    expect(
      await CLAUDE_CLI_CONVERSATIONS.transcriptImport?.admitTranscriptPath({
        store: projectsDir,
        transcriptPath: join(projectsDir, '-Users-ada-shared-project', 'escape', 'secret.jsonl')
      })
    ).toBeNull()
  })
})
