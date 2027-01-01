import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { WINDOWS_ONLY_AGENT_CLI_DIR } from '../../../codex-cli/windows-only-agent-cli'
import { isWslHostOrcadProcessAsync } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'
import { RuntimeProjectGroupController } from '../../repositories/runtime-project-group-controller'

vi.mock('../../../wsl/filesystem/wsl-guest-windows-drive-path', async (original) => ({
  ...(await original<object>()),
  isWslHostOrcadProcessAsync: vi.fn()
}))
vi.mock('../../../codex-cli/command', async (original) => ({
  ...(await original<object>()),
  resolveGuestNativeAgentCommandAsync: async (name: string) =>
    `${WINDOWS_ONLY_AGENT_CLI_DIR}/${name}`
}))

it.each([
  { startupPrompt: 'hi', startupSessionOptions: { agentCopy: 'claude.off' } },
  { startupPrompt: 'hi' },
  { startupDraft: 'hi' },
  { startupPrompt: 'hi', startupSessionOptions: { agentCopy: 'claude.stock' } }
])('stores no group folder when its agent cannot launch: %o', async (request) => {
  const off = request.startupSessionOptions?.agentCopy === 'claude.off'
  // A WSL-only check could mask a missing refusal on other hosts.
  vi.mocked(isWslHostOrcadProcessAsync).mockResolvedValue(!off)
  const createFolderWorkspace = vi.fn(() => ({ id: 'folder', folderPath: tmpdir() }))
  const store = {
    createFolderWorkspace,
    getProjectGroups: () => [{ id: 'group', name: 'Group', parentPath: tmpdir() }],
    getRepos: () => [],
    getSettings: () => ({
      agentCmdOverrides: request.startupSessionOptions ? { claude: '/opt/bin/claude' } : {},
      agentCopies: [
        { id: 'claude.off', name: 'Off', agent: 'claude', disabled: true },
        { id: 'claude.stock', name: 'Stock', agent: 'claude' }
      ],
      disabledTuiAgents: []
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a create reads only the store and the notice.
  const deps = { getStore: () => store, notifyReposChanged: vi.fn() } as never
  const groups = new RuntimeProjectGroupController(deps)

  await expect(
    groups.createFolderWorkspace({ projectGroupId: 'group', startupAgent: 'claude', ...request })
  ).rejects.toThrow(off ? 'This agent copy is turned off.' : 'claude is installed only on Windows')
  expect(createFolderWorkspace).not.toHaveBeenCalled()
})
