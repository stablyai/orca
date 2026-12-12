// #9827: a host that lost its own record of a pane's agent resumes what the opening client saved.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { PaneResumeHint } from '../../../../shared/agent-session/lifecycle/resume/pane-resume-hint'
import {
  ProvisioningRuntime,
  REPO,
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../../terminal/layout/orca-runtime-layout-owner-start-fixture'
import { committingSpawn } from '../../terminal/layout/bind-first-pane.test-fixture'

const layoutOwner = vi.hoisted(() => ({ isMain: false }))
vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  get ORCA_LAYOUT_OWNER_IS_MAIN() {
    return layoutOwner.isMain
  }
}))

const SESSION_ID = '0bc9e9f8-192c-4bd4-beb8-8b745c59c8b0'
const RESUMES = new RegExp(`resume'? '?${SESSION_ID}`)
const HINT: PaneResumeHint = {
  agent: 'codex',
  providerSession: { key: 'session_id', id: SESSION_ID }
}

const RESOLVED = { id: WORKTREE_ID, repoId: 'repo-1', path: '/workspace', connectionId: null }

/** One host process over `store`: its terminals live only as long as it does. */
function startHost(
  runtime: ReturnType<typeof setupLayoutOwnerRuntime>['runtime'],
  hookRows: readonly AgentStatusIpcPayload[]
) {
  const live = new Set<string>()
  Object.assign(runtime, {
    resolveWorkspaceSelector: async () => RESOLVED,
    getResolvedWorktreeMap: async () => new Map([[WORKTREE_ID, RESOLVED]]),
    refreshPtyWorktreeRecordsFromController: async () => new Set(live),
    resolveTerminalWorkspaceLaunchScope: async () => ({
      id: WORKTREE_ID,
      path: '/workspace',
      connectionId: null,
      repo: REPO,
      folderWorkspace: null
    }),
    getAgentProviderSessionRowsForPaneFn: (paneKey: string) =>
      hookRows.filter((row) => row.paneKey === paneKey)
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
  startHost(before, [])
  const terminal = await before.createTerminal(`id:${WORKTREE_ID}`, {})
  const { paneKey, tabId } = terminal
  if (!paneKey || !tabId) {
    throw new Error('the created terminal names no pane')
  }
  const leafId = paneKey.slice(tabId.length + 1)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the same fake store the first host ran on.
  const after = new ProvisioningRuntime(store as never)
  const spawn = startHost(after, hookRows)
  const open = (intent: 'user' | 'automatic', resumeHint?: PaneResumeHint) =>
    after.activateMobileSessionTab(`id:${WORKTREE_ID}`, tabId, leafId, {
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
  beforeEach(() => {
    layoutOwner.isMain = false
  })

  it('resumes the conversation the opening client saved', async () => {
    const host = await hostAfterReboot()
    await host.open('user', HINT)
    expect(reopenCommand(host.spawn)).toMatch(RESUMES)
  })

  it('starts a plain shell with no client hint, as before', async () => {
    const host = await hostAfterReboot()
    await host.open('user')
    expect(reopenCommand(host.spawn)).not.toMatch(RESUMES)
  })

  it('never resumes the hint on an automatic open', async () => {
    const host = await hostAfterReboot()
    await host.open('automatic', HINT)
    const calls = host.spawn.mock.calls
    expect(calls.every(([args]) => !RESUMES.test(args.command ?? ''))).toBe(true)
  })

  it('prefers the host’s own hook row over the client hint', async () => {
    const rows: AgentStatusIpcPayload[] = []
    const host = await hostAfterReboot(rows)
    rows.push({
      paneKey: host.paneKey,
      agentType: 'codex',
      providerSession: { key: 'session_id', id: 'host-own-session' },
      prompt: '',
      state: 'done',
      receivedAt: 1,
      stateStartedAt: 1,
      connectionId: null
    })
    await host.open('user', HINT)
    const command = reopenCommand(host.spawn)
    expect(command).toMatch(/host-own-session/)
    expect(command).not.toMatch(RESUMES)
  })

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
