import { afterEach, expect, it, vi } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  installOwnership,
  PROVIDER_SESSION
} from '../../../ai-vault/structured-sessions/structured-session-ownership.test-support'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { RuntimeAgentLaunchPreparation } from './runtime-agent-launch-preparation'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'

const realPlatform = process.platform

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform })
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
})

vi.mock('../../../wsl/discovery/wsl-availability', async (importOriginal) => ({
  ...(await importOriginal()),
  hasCachedWslAvailability: () => true,
  getCachedWslAvailability: () => true
}))

vi.mock('../../../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal()),
  hasCachedWslDistros: () => true,
  getCachedWslDistros: () => ['Ubuntu']
}))

const REPO_ID = 'repo-wsl'
const WORKSPACE: TerminalWorkspaceLaunchScope = {
  id: `${REPO_ID}::C:\\src\\proj`,
  path: 'C:\\src\\proj',
  connectionId: null,
  repo: null,
  folderWorkspace: null
}

function preparation(): RuntimeAgentLaunchPreparation {
  const store = partialRuntimeStore({
    getSettings: () => ({ localWindowsRuntimeDefault: { kind: 'windows-host' } }),
    getProjects: () => [
      {
        id: 'project-wsl',
        displayName: 'proj',
        badgeColor: '#000',
        sourceRepoIds: [REPO_ID],
        localWindowsRuntimePreference: { kind: 'wsl', distro: 'Ubuntu' },
        createdAt: 0,
        updatedAt: 0
      }
    ],
    getRepo: (id: string) =>
      id === REPO_ID
        ? {
            id: REPO_ID,
            path: 'C:\\src\\proj',
            displayName: 'proj',
            badgeColor: '#000',
            addedAt: 0,
            executionHostId: 'local'
          }
        : undefined
  })
  return new RuntimeAgentLaunchPreparation({
    getStore: () => store,
    getRuntimeId: () => 'runtime',
    getAccounts: () => {
      throw new Error('accounts are unused during the ownership precheck')
    },
    ensureStructuredAgentSessionHost: async () => undefined
  })
}

it('refuses a pinned Windows resume of a chat-owned session', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  installOwnership({ workspaceId: WORKSPACE.id })
  await expect(
    preparation().checkFreshStart(WORKSPACE, WORKSPACE.path, undefined, {
      command: `codex resume ${PROVIDER_SESSION}`,
      shellOverride: 'powershell.exe',
      forceHostRuntime: true
    })
  ).rejects.toThrow('agent_session_conflict')
})

it('leaves an unpinned WSL resume to the guest', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  installOwnership({ workspaceId: WORKSPACE.id })
  await expect(
    preparation().checkFreshStart(WORKSPACE, WORKSPACE.path, undefined, {
      command: `codex resume ${PROVIDER_SESSION}`
    })
  ).resolves.toBeUndefined()
})
