import fs, { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { projectHostSetupProjectionFromRepos } from '../../../shared/project/host-setup/project-host-setup-projection'
import type { Repo } from '../../../shared/repository/repo-types'
import { filesystemTypeIsLocalDisk } from '../../orcad/instance-lock/orcad-data-root-locality'
import { projectCheckoutIdentity, readBoundedProjectInstructions } from './bot-project-agents-md'
import { makeTestBot } from '../core/bot.test-fixture'
import { appendBotBoundProjectInstructions } from './bot-project-session-context'

// Linux containers can place tmpdir on a layered mount. Determine support independently
// so a regression returning null on supported local storage still fails the positive test.
async function unsupportedLinuxFixture(root: string): Promise<boolean> {
  if (process.platform !== 'linux') {
    return false
  }
  const { type } = await fs.statfs(root)
  return (
    type === 0x794c7630 ||
    type === 0xf15f ||
    !filesystemTypeIsLocalDisk('linux', type, () => null) ||
    (await fs.stat(root, { bigint: true })).birthtimeNs <= 0n ||
    (await fs.statfs('/proc/self/fd').catch(() => null))?.type !== 0x9fa0
  )
}

it('only delivers discovered AGENTS.md while the same local repository remains trusted and unambiguous', async ({
  onTestFinished
}) => {
  const path = await fs.realpath(await mkdtemp(join(tmpdir(), 'orca-bot-instructions-')))
  onTestFinished(() => rm(path, { recursive: true, force: true }))
  await writeFile(join(path, 'AGENTS.md'), 'local-only guidance')
  const repo: Repo = {
    id: 'api',
    path,
    kind: 'git',
    displayName: 'API',
    badgeColor: '#737373',
    addedAt: 1
  }
  const repos = [repo]
  const { projects, setups } = projectHostSetupProjectionFromRepos(repos)
  const checkoutId = await projectCheckoutIdentity(path)
  const bot = makeTestBot({
    projectId: projects[0].id,
    loadProjectAgentsMd: {
      projectId: projects[0].id,
      repoId: 'api',
      path,
      addedAt: 1,
      checkoutId: checkoutId ?? undefined
    },
    chatSessionId: 'home'
  })
  const instructions = () =>
    appendBotBoundProjectInstructions(
      'base',
      bot,
      () => ({
        getBots: () => [bot],
        getRepo: (id) => repos.find((entry) => entry.id === id),
        getRepos: () => repos,
        getProjects: () => [...projects],
        getProjectHostSetups: () => [...setups]
      }),
      {
        sessionId: 'home',
        providerHandleChain: [],
        location: {
          workspaceId: 'folder:w1',
          workspaceKind: 'folder',
          executionHostId: 'local',
          wslDistro: null
        }
      }
    )

  if (
    (await unsupportedLinuxFixture(path)) ||
    !['linux', 'darwin', 'win32'].includes(process.platform) ||
    (process.platform === 'darwin' &&
      !(await (
        await import('../../git/worktrees/creation/worktree-cow-clone-helper')
      ).resolveWorktreeCowHelperPath()))
  ) {
    expect(checkoutId).toBeNull()
    expect(await instructions()).not.toContain('local-only guidance')
    return
  }
  expect(await instructions()).toContain('local-only guidance')
  const other = await mkdtemp(join(path, 'other-'))
  const otherId = await projectCheckoutIdentity(other)
  expect(otherId).toBeTruthy()
  expect(otherId).not.toBe(checkoutId)
  const grant = bot.loadProjectAgentsMd
  if (!grant || !otherId) {
    throw new Error('missing checkout grant')
  }
  bot.loadProjectAgentsMd = { ...grant, checkoutId: otherId }
  expect(await instructions()).not.toContain('local-only guidance')
  bot.loadProjectAgentsMd = grant
  // Re-registering a checkout under the same project and repo IDs needs fresh consent.
  repo.addedAt = 2
  expect(await instructions()).not.toContain('local-only guidance')
  repo.addedAt = 1
  const pending = instructions()
  repo.agentWorkspaceTrust = 'agent-asks'
  const guidance = await pending
  expect(guidance).toContain('## Bound Project')
  expect(guidance).toContain(path)
  expect(guidance).not.toContain('local-only guidance')
  delete repo.agentWorkspaceTrust
  repos.push({ ...repo, executionHostId: 'ssh:other' })
  expect(await instructions()).not.toContain('local-only guidance')
})

it('revalidates a configured path once after a file identity change and never accepts a mismatched handle', async ({
  onTestFinished
}) => {
  const root = await mkdtemp(join(tmpdir(), 'orca-bot-handle-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'AGENTS.md'), 'project guidance')
  await writeFile(join(root, 'other.md'), 'different fixture')
  const handle = await fs.open(join(root, 'other.md'), 'r')
  const open = vi.spyOn(fs, 'open').mockResolvedValueOnce(handle)
  try {
    expect(await readBoundedProjectInstructions(root, 'AGENTS.md', false)).toBe('project guidance')
    open.mockRejectedValueOnce(Object.assign(new Error('save in progress'), { code: 'ENOENT' }))
    expect(await readBoundedProjectInstructions(root, 'AGENTS.md', false)).toBe('project guidance')
    const first = await fs.open(join(root, 'other.md'), 'r')
    const second = await fs.open(join(root, 'other.md'), 'r')
    open.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    expect(await readBoundedProjectInstructions(root, 'AGENTS.md', false)).toBeNull()
    expect(first.fd).toBe(-1)
    expect(second.fd).toBe(-1)
    expect(handle.fd).toBe(-1)
  } finally {
    open.mockRestore()
    await handle.close()
  }
})

it.runIf(process.platform === 'linux')(
  'fails closed when Linux cannot verify the descriptor filesystem',
  async ({ onTestFinished }) => {
    const root = await fs.realpath(await mkdtemp(join(tmpdir(), 'orca-bot-descriptors-')))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    await writeFile(join(root, 'AGENTS.md'), 'configured guidance')
    const checkoutId = await projectCheckoutIdentity(root)
    if (await unsupportedLinuxFixture(root)) {
      expect(checkoutId).toBeNull()
      expect(await readBoundedProjectInstructions(root, 'AGENTS.md', false)).toBe(
        'configured guidance'
      )
      return
    }
    expect(checkoutId).toBeTruthy()
    const statfs = fs.statfs
    const probe = vi.spyOn(fs, 'statfs').mockRejectedValueOnce(new Error('unavailable'))
    onTestFinished(() => {
      probe.mockRestore()
    })
    expect(
      await readBoundedProjectInstructions(root, 'AGENTS.md', true, checkoutId ?? undefined)
    ).toBeNull()
    const descriptorFs = await statfs('/proc/self/fd')
    const checkoutFs = await statfs(root)
    // Procfs is healthy, but the directory handle reports NFS, FUSE, a layered or unknown mount.
    for (const type of [0x6969, 0x65735546, 0x794c7630, 0]) {
      probe.mockImplementation(async (path) =>
        path === '/proc/self/fd' ? descriptorFs : { ...checkoutFs, type }
      )
      expect(await projectCheckoutIdentity(root)).toBeNull()
      expect(
        await readBoundedProjectInstructions(root, 'AGENTS.md', true, checkoutId ?? undefined)
      ).toBeNull()
    }
    expect(await readBoundedProjectInstructions(root, 'AGENTS.md', false)).toBe(
      'configured guidance'
    )
  }
)
