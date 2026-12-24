import { describe, expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { makePty, makeRow } from '../../terminal/recovery/terminal-usage-limit.test-fixture'
import type { ResumedAgentSession } from './agent-session-resume-claims'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'

const WORKTREE_ID = 'wt-1'

class LiveHolderProbeRuntime extends OrcaRuntimeService {
  probeLiveInAnotherPane(
    session: ResumedAgentSession,
    ownPaneKey: string | null,
    legacyOwnPaneKey?: string | null
  ): Promise<boolean> {
    return this.isProviderSessionLiveInAnotherPane(session, ownPaneKey, legacyOwnPaneKey)
  }
}

function setup(overrides: {
  row?: Partial<AgentStatusIpcPayload>
  verdict?: 'live' | 'unverifiable' | 'exited' | null
}) {
  const session = getDefaultWorkspaceSession()
  const panes = Array.from({ length: 2 }, (_, i) => {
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
      providerSession: { key: 'session_id', id: String(i) }
    } as const
  })
  session.tabsByWorktree[WORKTREE_ID] = panes.map(({ pty }, i) => ({
    id: `tab-${i}`,
    ptyId: pty.ptyId,
    worktreeId: WORKTREE_ID,
    title: '',
    customTitle: null,
    color: null,
    sortOrder: i,
    createdAt: 1
  }))
  const runtime = new LiveHolderProbeRuntime(
    partialRuntimeStore({ getWorkspaceSession: () => session })
  )
  Object.assign(runtime, {
    ptysById: new Map(panes.map((p) => [p.pty.ptyId, p.pty])),
    paneOfPty: (pty: (typeof panes)[number]['pty']) => pty,
    getWorkspaceSessionForWorktree: () => session,
    getAgentRowsForProviderSession: () => [
      makeRow({
        paneKey: panes[1].paneKey,
        providerSession: panes[0].providerSession,
        ...overrides.row
      })
    ],
    checkHookAgentPresenceFn: async () => overrides.verdict ?? null
  })
  const dormant: ResumedAgentSession = {
    agent: 'claude',
    providerSession: panes[0].providerSession
  }
  return { runtime, dormant, ownPaneKey: panes[0].paneKey }
}

describe('resuming a dormant pane that shares its session with a live sibling', () => {
  it('releases a restored local sibling row from before this process started', async () => {
    const { runtime, dormant, ownPaneKey } = setup({ verdict: null, row: { receivedAt: 1 } })
    expect(await runtime.probeLiveInAnotherPane(dormant, ownPaneKey, ownPaneKey)).toBe(false)
  })

  it('keeps holding for a fresh local row, a remote row, or a live/unverifiable verdict', async () => {
    const fresh = setup({ verdict: null, row: { receivedAt: Date.now() + 60_000 } })
    expect(await fresh.runtime.probeLiveInAnotherPane(fresh.dormant, fresh.ownPaneKey)).toBe(true)

    const remote = setup({
      verdict: null,
      row: { connectionId: 'ssh-1', receivedAt: 1 }
    })
    expect(await remote.runtime.probeLiveInAnotherPane(remote.dormant, remote.ownPaneKey)).toBe(
      true
    )

    for (const verdict of ['live', 'unverifiable'] as const) {
      const live = setup({ verdict, row: { receivedAt: 1 } })
      expect(await live.runtime.probeLiveInAnotherPane(live.dormant, live.ownPaneKey)).toBe(true)
    }

    const exited = setup({ verdict: 'exited', row: { receivedAt: 1 } })
    expect(await exited.runtime.probeLiveInAnotherPane(exited.dormant, exited.ownPaneKey)).toBe(
      false
    )
  })
})
