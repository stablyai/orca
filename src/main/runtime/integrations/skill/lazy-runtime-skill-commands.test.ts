import { homedir } from 'node:os'
import { expect, it } from 'vitest'
import { LazyRuntimeSkillCommands } from './lazy-runtime-skill-commands'

it('cancels an install while skill commands are loading for the first time', async () => {
  const commands = new LazyRuntimeSkillCommands({
    getRuntimeId: () => 'test-runtime',
    getUserDataPath: homedir,
    isPackaged: () => true,
    getSettings: () => ({}),
    listRepos: () => [],
    listFolderWorkspaces: () => [],
    listResolvedWorktrees: async () => [],
    showManagedWorktree: () => Promise.reject(new Error('unexpected worktree lookup')),
    skillTransactionRecovery: Promise.resolve()
  })
  const operationId = 'first-install'
  expect(await commands.cancelSharedSkillInstall(operationId)).toBe(false)

  const install = commands.installSharedSkillRequest({
    operationId,
    package: {
      packageId: 'test-package',
      versionId: 'test-version',
      packageDigest: 'a'.repeat(64),
      archiveSha256: 'b'.repeat(64),
      compressedBytes: 1
    },
    ingress: {
      kind: 'download-grant',
      url: 'https://example.invalid/skill.tar',
      expiresAt: '2000-01-01T00:00:00Z'
    },
    destination: { scope: 'global' }
  })
  const [cancel, result] = await Promise.allSettled([
    commands.cancelSharedSkillInstall(operationId),
    install
  ])
  expect(cancel).toEqual({ status: 'fulfilled', value: true })
  expect(result).toMatchObject({ status: 'fulfilled', value: { status: 'cancelled' } })
})
