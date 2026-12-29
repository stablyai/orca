import { expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { makePty, makeRow } from '../../terminal/recovery/terminal-usage-limit.test-fixture'
import { materializeWorktreePushTargetRemote } from '../../../git/remotes/worktree-push-target-materialization'

vi.mock('../../../git/remotes/worktree-push-target-materialization', () => ({
  materializeWorktreePushTargetRemote: vi.fn()
}))

function listing(count: number) {
  const worktreeId = 'wt-1'
  let reads = 0
  const session = getDefaultWorkspaceSession()
  const panes = Array.from({ length: count }, (_, i) => {
    const leafId = `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`
    const tabId = `tab-${i}`
    const paneKey = `${tabId}:${leafId}`
    const pty = { ...makePty(`pty-${i}`), tabId, paneKey }
    session.terminalLayoutsByTabId[tabId] = {
      root: { type: 'leaf', leafId },
      activeLeafId: leafId,
      expandedLeafId: null,
      ptyIdsByLeafId: { [leafId]: pty.ptyId }
    }
    return {
      agent: 'claude',
      pty,
      paneKey,
      session: { key: 'session_id', id: String(i) }
    } as const
  })
  session.tabsByWorktree[worktreeId] = panes.map(({ pty }, i) => ({
    get id() {
      reads++
      return `tab-${i}`
    },
    ptyId: pty.ptyId,
    worktreeId,
    title: '',
    customTitle: null,
    color: null,
    sortOrder: i,
    createdAt: 1
  }))
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({ getWorkspaceSession: () => session }),
    undefined,
    { checkHookAgentPresence: async () => 'exited' }
  )
  runtime.parts.ptyHost.setPtyController({
    getForegroundProcess: async () => null,
    write: () => true,
    kill: () => true,
    stopAndWait: async () => true
  })
  const { records, sessions, catalog, launches } = runtime.parts
  for (const { pty } of panes) {
    records.terminalIdentity.createPty(pty)
  }
  Object.assign(records, { paneOfPty: (pty: (typeof panes)[number]['pty']) => pty })
  Object.assign(sessions, { getWorkspaceSessionForWorktree: () => session })
  Object.assign(catalog, {
    resolveGitWorktreeSelector: async () => ({
      id: worktreeId,
      path: '/fake',
      repoId: 'repo',
      pushTarget: { remoteName: 'fork', remoteUrl: 'https://example.invalid/fork' }
    })
  })
  Object.assign(launches, { resolveMobileSessionResumeCommand: () => ({ command: 'resume' }) })

  reads = 0
  return { runtime, panes, session, reads: () => reads }
}

// #76757 inspected each tab by walking the layout twice and prepared a fork remote on each read.
it.each([100, 1000])(
  'inspects %i panes in one layout pass without preparing Git',
  async (count) => {
    const { runtime, panes, session, reads } = listing(count)
    let lookups = 0
    let bindings = 0
    const pass = {}
    const { agents, records } = runtime.parts
    Object.assign(agents, {
      getAgentRowsForProviderSession: (
        _agent: string,
        providerSession: (typeof panes)[number]['session']
      ) => {
        lookups++
        return [
          makeRow({
            paneKey: panes[(Number(providerSession.id) + 1) % count].paneKey,
            providerSession
          })
        ]
      }
    })
    Object.assign(records, {
      captureTerminalPaneReader: () => (pty: (typeof panes)[number]['pty']) => {
        bindings++
        return pty
      }
    })
    for (const pane of panes) {
      expect(await runtime.parts.restarts.manualPaneRestartRefusal(pane, pass)).toBeNull()
    }
    await vi.dynamicImportSettled()
    expect(materializeWorktreePushTargetRemote).toHaveBeenCalledTimes(0)
    expect(reads()).toBe(count)
    expect(lookups).toBe(count)
    expect(bindings).toBe(count)
    session.tabsByWorktree['wt-1'] = []
    expect(await runtime.parts.restarts.manualPaneRestartRefusal(panes[0])).toBe(
      'saved_layout_differs'
    )
  }
)
