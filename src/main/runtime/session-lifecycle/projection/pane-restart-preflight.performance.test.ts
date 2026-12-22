import { expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { makePty, makeRow } from '../../terminal/recovery/terminal-usage-limit.test-fixture'
import { materializeWorktreePushTargetRemote } from '../../../ipc/worktrees/worktree-remote'

vi.mock('../../../ipc/worktrees/worktree-remote', () => ({
  materializeWorktreePushTargetRemote: vi.fn()
}))

function listing(count: number) {
  const worktreeId = 'wt-1'
  const leafId = '11111111-1111-4111-8111-111111111111'
  let reads = 0
  const session = getDefaultWorkspaceSession()
  const panes = Array.from({ length: count }, (_, i) => {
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
    partialRuntimeStore({ getWorkspaceSession: () => session })
  )
  runtime.setPtyController({
    getForegroundProcess: async () => null,
    write: () => true,
    kill: () => true,
    stopAndWait: async () => true
  })
  const ptysById = new Map(panes.map((p) => [p.pty.ptyId, p.pty]))
  Object.assign(runtime, {
    ptysById,
    paneOfPty: (pty: (typeof panes)[number]['pty']) => pty,
    getWorkspaceSessionForWorktree: () => session,
    resolveGitWorktreeSelector: async () => ({
      id: worktreeId,
      path: '/fake',
      repoId: 'repo',
      pushTarget: { remoteName: 'fork', remoteUrl: 'https://example.invalid/fork' }
    }),
    resolveMobileSessionResumeCommand: () => ({ command: 'resume' })
  })

  reads = 0
  return { runtime, panes, session, ptysById, reads: () => reads }
}

it.each(['disconnected', 'live elsewhere', 'replaced', 'disconnected during lookup'])(
  'excludes a pane that is %s from the move listing',
  async (condition) => {
    const { runtime, panes, ptysById } = listing(2)
    const pane = panes[0]
    pane.pty.connected = condition !== 'disconnected'
    Object.assign(runtime, {
      getAgentRowsForProviderSession: () => [
        makeRow({ paneKey: panes[1].paneKey, providerSession: pane.session })
      ],
      checkHookAgentPresenceFn: async () => {
        if (condition === 'replaced') {
          ptysById.set(pane.pty.ptyId, { ...pane.pty, incarnationId: 'replacement' })
          return 'exited'
        }
        if (condition === 'disconnected during lookup') {
          pane.pty.connected = false
          return 'exited'
        }
        return 'running'
      }
    })
    expect(await runtime.manualPaneRestartRefusal(pane)).toBe(
      condition === 'live elsewhere' ? 'busy' : 'not_local'
    )
  }
)

// #76757 inspected each tab by walking the layout twice and prepared a fork remote on each read.
it.each([100, 1000])(
  'inspects %i panes in one layout pass without preparing Git',
  async (count) => {
    const { runtime, panes, session, reads } = listing(count)
    let lookups = 0
    let bindings = 0
    const pass = {}
    Object.assign(runtime, {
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
      },
      captureTerminalPaneReader: () => (pty: (typeof panes)[number]['pty']) => {
        bindings++
        return pty
      },
      checkHookAgentPresenceFn: async () => 'exited'
    })
    for (const pane of panes) {
      expect(await runtime.manualPaneRestartRefusal(pane, pass)).toBeNull()
    }
    await vi.dynamicImportSettled()
    expect(materializeWorktreePushTargetRemote).toHaveBeenCalledTimes(0)
    expect(reads()).toBe(count)
    expect(lookups).toBe(count)
    expect(bindings).toBe(count)
    session.tabsByWorktree['wt-1'] = []
    expect(await runtime.manualPaneRestartRefusal(panes[0])).toBe('saved_layout_differs')
  }
)
