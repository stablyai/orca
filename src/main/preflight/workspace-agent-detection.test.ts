import { afterEach, expect, it, vi } from 'vitest'
import {
  multiRepoFolder,
  multiRepoFolderStore
} from '../../shared/folder-workspaces/multi-repo-folder.test-fixture'
import * as agentDetection from './agent-detection'
import * as structuredShellEnv from '../runtime/agent-session/environment/structured-agent-shell-environment'
import { onAgentsRefreshedOnHost } from './agents-refreshed-on-host'
import { atRestCommandContextRevision } from '../native-chat/agent-session-wire/options/at-rest-command-context'
import {
  HOST_DEFAULT_AGENT_DETECTION,
  refreshAgentsOnHost,
  resolveWorkspaceAgentDetectionHost
} from './workspace-agent-detection'

const originalPlatform = process.platform
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  Object.defineProperty(process, 'platform', { value: originalPlatform })
})

it('detects agents in the WSL runtime for a local folder workspace that spans several repos', () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  expect(
    resolveWorkspaceAgentDetectionHost(multiRepoFolderStore('Ubuntu'), {
      kind: 'folder',
      folderWorkspaceId: multiRepoFolder.id
    })
  ).toMatchObject({
    kind: 'local',
    context: { projectRuntime: { status: 'resolved', runtime: { kind: 'wsl', distro: 'Ubuntu' } } }
  })
})

it('skips host cache retirement and refresh notifications on unchanged background revalidation, and notifies when a CLI changes', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  Object.defineProperty(process, 'platform', { value: 'linux' })
  const captureShell = vi
    .spyOn(structuredShellEnv, 'captureHostShellEnvironment')
    .mockResolvedValue(undefined)
  const probe = vi.spyOn(agentDetection, 'refreshShellPathAndDetectAgents').mockResolvedValueOnce({
    agents: ['claude', 'codex'],
    addedPathSegments: [],
    shellHydrationOk: true,
    pathSource: 'shell_hydrate',
    pathFailureReason: 'none'
  })
  const notified = vi.fn()
  const unsubscribe = onAgentsRefreshedOnHost(notified)
  try {
    const revBeforeUnchanged = atRestCommandContextRevision()
    await refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, false, {
      previousAgents: ['codex', 'claude']
    })
    expect(notified).not.toHaveBeenCalled()
    expect(captureShell).not.toHaveBeenCalled()
    expect(atRestCommandContextRevision()).toBe(revBeforeUnchanged)

    probe.mockResolvedValueOnce({
      agents: ['claude', 'codex', 'antigravity'],
      addedPathSegments: [],
      shellHydrationOk: true,
      pathSource: 'shell_hydrate',
      pathFailureReason: 'none'
    })
    vi.advanceTimersByTime(60_000)
    await refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, false, {
      previousAgents: ['claude', 'codex']
    })
    expect(captureShell).toHaveBeenCalledTimes(1)
    expect(notified).toHaveBeenCalledTimes(1)
    expect(notified).toHaveBeenCalledWith(false)
    expect(atRestCommandContextRevision()).toBeGreaterThan(revBeforeUnchanged)
  } finally {
    unsubscribe()
  }
})
