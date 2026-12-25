import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { removeAiVaultSessionPathPermanently } from './ai-vault-remote-delete-registry'
import { deleteAiVaultSessionFile } from './session-delete'

let root: string | null = null

afterEach(async () => {
  if (root) {
    await rm(root, { recursive: true, force: true })
    root = null
  }
})

describe('deleting a Claude session from a project folder linked into the projects folder', () => {
  it('removes the transcript and keeps the linked folder', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-claude-linked-delete-')))
    const projectsDir = join(root, '.claude', 'projects')
    const store = join(root, 'nas', 'shared-project-sessions')
    const sessionId = '8f0c7a52-3b1e-4d6a-9c2f-5e4b3a2d1c0f'
    await mkdir(projectsDir, { recursive: true })
    await mkdir(store, { recursive: true })
    await writeFile(join(store, `${sessionId}.jsonl`), '{}\n')
    await mkdir(join(store, sessionId, 'subagents'), { recursive: true })
    await writeFile(join(store, sessionId, 'subagents', 'agent-1.jsonl'), '{}\n')
    await writeFile(join(store, 'other-session.jsonl'), '{}\n')
    // Junctions need no admin rights on Windows.
    await symlink(
      store,
      join(projectsDir, '-Users-ada-shared-project'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    const result = await deleteAiVaultSessionFile(
      {
        agent: 'claude',
        sessionId,
        filePath: join(projectsDir, '-Users-ada-shared-project', `${sessionId}.jsonl`),
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        rootOptions: { claudeProjectsDir: projectsDir }
      },
      removeAiVaultSessionPathPermanently
    )

    expect(result).toEqual({ outcome: 'deleted' })
    expect(existsSync(join(store, `${sessionId}.jsonl`))).toBe(false)
    expect(existsSync(join(store, sessionId))).toBe(false)
    expect((await lstat(join(projectsDir, '-Users-ada-shared-project'))).isSymbolicLink()).toBe(
      true
    )
    expect(
      await readFile(join(projectsDir, '-Users-ada-shared-project', 'other-session.jsonl'), 'utf8')
    ).toBe('{}\n')
  })

  it('keeps a same-named folder in the linked folder when there is no transcript beside it', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-claude-linked-delete-')))
    const projectsDir = join(root, '.claude', 'projects')
    const store = join(root, 'nas', 'shared-project')
    const name = 'build'
    await mkdir(projectsDir, { recursive: true })
    await mkdir(join(store, name), { recursive: true })
    await writeFile(join(store, name, 'keep.txt'), 'keep\n')
    await symlink(
      store,
      join(projectsDir, '-Users-ada-shared-project'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    const result = await deleteAiVaultSessionFile(
      {
        agent: 'claude',
        sessionId: name,
        filePath: join(projectsDir, '-Users-ada-shared-project', `${name}.jsonl`),
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        rootOptions: { claudeProjectsDir: projectsDir }
      },
      removeAiVaultSessionPathPermanently
    )

    expect(result).toEqual({ outcome: 'deleted' })
    expect(await readFile(join(store, name, 'keep.txt'), 'utf8')).toBe('keep\n')
  })
})
