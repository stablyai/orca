import { runProcess } from '@orca/process-host'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { checkpointKnowledgeGit } from './knowledge-git-history'
import type { KnowledgePublication } from '../../../shared/knowledge/knowledge-publication'

it('commits the publication snapshot without sweeping staged work and replays the same checkpoint', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-knowledge-git-'))
  const git = async (...args: string[]) => {
    const result = await runProcess({
      program: 'git',
      cwd: root,
      args: [
        '-c',
        'commit.gpgsign=false',
        '-c',
        'user.name=Fixture owner',
        '-c',
        'user.email=fixture@example.invalid',
        ...args
      ],
      maxOutputBytes: 1024 * 1024
    })
    if (result.code !== 0) {
      throw new Error(result.stderr)
    }
    return result.stdout.trim()
  }
  try {
    await git('init', '--quiet', '--template=')
    await writeFile(join(root, 'README.md'), 'Existing repository content\n')
    await git('add', '--', 'README.md')
    await git('commit', '--quiet', '-m', 'Fixture baseline')
    await writeFile(join(root, 'unrelated.txt'), 'User staged work\n')
    await git('add', '--', 'unrelated.txt')
    await mkdir(join(root, 'private', 'projects'), { recursive: true })
    await writeFile(join(root, 'private', 'projects', 'garden.md'), 'A newer external edit\n')
    const plan: KnowledgePublication = {
      requestId: '123e4567-e89b-42d3-a456-426614174000',
      operation: 'save_page',
      payloadHash: 'a'.repeat(64),
      agentId: 'fixture-bot',
      scope: { visibility: 'private' },
      before: {
        format: 'knowledge-vault-v2',
        vaultId: '123e4567-e89b-42d3-a456-426614174001',
        generation: 0,
        publicationId: '123e4567-e89b-42d3-a456-426614174002'
      },
      after: {
        format: 'knowledge-vault-v2',
        vaultId: '123e4567-e89b-42d3-a456-426614174001',
        generation: 1,
        publicationId: '123e4567-e89b-42d3-a456-426614174003'
      },
      changes: [
        {
          path: 'private/projects/garden.md',
          beforeHash: null,
          beforeBytesBase64: null,
          bytesBase64: Buffer.from('The published garden plan\n').toString('base64')
        }
      ],
      guards: []
    }
    const commit = await checkpointKnowledgeGit(root, plan, '2026-12-06T12:00:00Z')
    expect(await git('show', 'HEAD:private/projects/garden.md')).toBe('The published garden plan')
    expect(await git('diff', '--cached', '--name-only')).toBe('unrelated.txt')
    expect(await git('diff', '--name-only')).toBe('private/projects/garden.md')
    expect(await git('ls-tree', '-r', '--name-only', 'HEAD')).toBe(
      'README.md\nprivate/projects/garden.md'
    )
    expect(await checkpointKnowledgeGit(root, plan, '2026-12-06T12:00:00Z')).toBe(commit)
    expect(await git('log', '--format=%s', '-2')).toBe('Knowledge: save_page\nFixture baseline')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
