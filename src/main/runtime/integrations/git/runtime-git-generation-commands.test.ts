import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { expect, it, vi } from 'vitest'
import type { RuntimeGitTarget } from './runtime-git-command-target'
import { RuntimeGitGenerationCommands } from './runtime-git-generation-commands'

const { generateCommitMessageFromContext } = vi.hoisted(() => ({
  generateCommitMessageFromContext: vi.fn()
}))
vi.mock('../../../text-generation/commit-message-text-generation', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  generateCommitMessageFromContext
}))

it('rejects a message for staged files that were replaced while the agent was running', async () => {
  const cache = join(homedir(), '.cache')
  await mkdir(cache, { recursive: true })
  const repo = await mkdtemp(join(cache, 'orca-staged-generation-'))
  const git = async (...args: string[]) => {
    const result = await runProcess({
      program: 'git',
      args,
      cwd: repo,
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: join(repo, 'no-global-config'),
        GIT_CONFIG_NOSYSTEM: '1'
      }
    })
    if (result.code !== 0) {
      throw new Error(result.stderr)
    }
    return result.stdout
  }
  const started = Promise.withResolvers<string>()
  const reply = Promise.withResolvers<{ success: true; message: string }>()
  generateCommitMessageFromContext.mockImplementationOnce((context: { stagedSummary: string }) => {
    started.resolve(context.stagedSummary)
    return reply.promise
  })
  const info = { path: repo, head: '', branch: 'main', isBare: false, isMainWorktree: true }
  const worktree: RuntimeGitTarget['worktree'] = {
    ...info,
    git: info,
    id: 'wt-1',
    repoId: 'repo-1',
    displayName: 'repo',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
  const commands = new RuntimeGitGenerationCommands({
    resolveRuntimeGitTarget: async () => ({ worktree, executionHostId: 'local' }),
    getRuntimeSettings: () => {
      throw new Error('expected the resolved agent params')
    }
  })
  const options = { sourceControlAiResolvedParams: { agentId: 'custom' as const, model: '' } }
  try {
    await git('init', '-q')
    await git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '--allow-empty',
      '-qm',
      'Initial'
    )
    await writeFile(join(repo, 'a.txt'), 'First file\n')
    await writeFile(join(repo, 'b.txt'), 'Second file\n')
    await git('add', 'a.txt')

    const generating = commands.generateRuntimeCommitMessage('wt-1', options)
    await expect(Promise.race([started.promise, generating])).resolves.toBe('A\ta.txt')
    await git('reset', '-q', 'HEAD', '--', 'a.txt')
    await git('add', 'b.txt')
    reply.resolve({ success: true, message: 'Add the first file' })
    await expect(generating).resolves.toMatchObject({
      success: false,
      errorCode: 'stagedChangesChanged'
    })

    generateCommitMessageFromContext.mockImplementationOnce(async () => {
      await writeFile(join(repo, 'b.txt'), 'Unstaged edit to the second file\n')
      return { success: true, message: 'Add the second file' }
    })
    await expect(commands.generateRuntimeCommitMessage('wt-1', options)).resolves.toEqual({
      success: true,
      message: 'Add the second file'
    })
  } finally {
    reply.resolve({ success: true, message: 'Add the first file' })
    await rm(repo, { recursive: true, force: true })
  }
})
