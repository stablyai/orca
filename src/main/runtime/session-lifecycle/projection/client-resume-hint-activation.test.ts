// #9827: a host that lost its own record of a pane's agent resumes what the opening client saved.
import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { PaneResumeHint } from '../../../../shared/agent-session/lifecycle/resume/pane-resume-hint'
import {
  ProvisioningRuntime,
  REPO,
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../../terminal/layout/orca-runtime-layout-owner-start-fixture'
import { committingSpawn } from '../../terminal/layout/bind-first-pane.test-fixture'

const SESSION_ID = '0bc9e9f8-192c-4bd4-beb8-8b745c59c8b0'
const RESUMES = new RegExp(`resume'? '?${SESSION_ID}`)
const HINT: PaneResumeHint = {
  agent: 'codex',
  providerSession: { key: 'session_id', id: SESSION_ID }
}

const RESOLVED = { id: WORKTREE_ID, repoId: 'repo-1', path: '/workspace', connectionId: null }

/** One host process over `store`: its terminals live only as long as it does. */
function startHost(runtime: ReturnType<typeof setupLayoutOwnerRuntime>['runtime']) {
  const live = new Set<string>()
  runtime.parts.registry.refreshPtyWorktreeRecordsFromController = async () => new Set(live)
  Object.assign(runtime.parts.catalog, {
    resolveWorkspaceSelector: async () => RESOLVED,
    getResolvedWorktreeMap: async () => new Map([[WORKTREE_ID, RESOLVED]]),
    resolveTerminalWorkspaceLaunchScope: async () => ({
      id: WORKTREE_ID,
      path: '/workspace',
      connectionId: null,
      repo: REPO,
      folderWorkspace: null
    })
  })
  const spawn = vi.fn(
    async (_args: { worktreeId?: string; tabId?: string; leafId?: string; command?: string }) => {
      const id = `pty-${spawn.mock.calls.length}-${Math.random().toString(36).slice(2, 8)}`
      live.add(id)
      return { id }
    }
  )
  runtime.setPtyController({
    spawn: committingSpawn(runtime, spawn),
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null
  })
  return spawn
}

/** A host with one shell pane, restarted with every terminal gone (a distro reboot). */
async function hostAfterReboot(hookRows: AgentStatusIpcPayload[] = []) {
  const { runtime: before, store } = setupLayoutOwnerRuntime()
  Object.assign(store, { getAllWorktreeMeta: () => ({}), getWorktreeMeta: () => undefined })
  startHost(before)
  const terminal = await before.parts.launches.createTerminal(`id:${WORKTREE_ID}`, {})
  const { paneKey, tabId } = terminal
  if (!paneKey || !tabId) {
    throw new Error('the created terminal names no pane')
  }
  const leafId = paneKey.slice(tabId.length + 1)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the same fake store the first host ran on.
  const after = new ProvisioningRuntime(store as never, undefined, {
    getAgentProviderSessionRowsForPane: (paneKey) =>
      hookRows.filter((row) => row.paneKey === paneKey)
  })
  const spawn = startHost(after)
  const open = (intent: 'user' | 'automatic', resumeHint?: PaneResumeHint) =>
    after.parts.tabEdits.activateMobileSessionTab(`id:${WORKTREE_ID}`, tabId, leafId, {
      person: 'owner',
      intent,
      notifyClients: false,
      navigation: 'caller',
      ...(resumeHint ? { resumeHint } : {})
    })
  return { spawn, open, paneKey }
}

function reopenCommand(spawn: ReturnType<typeof startHost>): string {
  expect(spawn).toHaveBeenCalledTimes(1)
  return spawn.mock.calls[0]![0].command ?? ''
}

describe('opening a host pane whose host lost its record of the agent (#9827)', () => {
  it('ignores the hint while the host holds any provider row for the pane, even a relayed one naming the same conversation', async () => {
    const rows: AgentStatusIpcPayload[] = []
    const host = await hostAfterReboot(rows)
    rows.push({
      paneKey: host.paneKey,
      agentType: 'codex',
      providerSession: HINT.providerSession,
      prompt: '',
      state: 'done',
      receivedAt: 1,
      stateStartedAt: 1,
      connectionId: 'ssh-relay-1'
    })
    await host.open('user', HINT)
    const command = reopenCommand(host.spawn)
    expect(command).not.toMatch(RESUMES)
  })
})
