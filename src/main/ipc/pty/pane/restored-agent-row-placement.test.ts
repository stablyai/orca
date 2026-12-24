import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { postHookEvent } from '../../../agent-hooks/server/testing/server.test-fixtures'
import type { Store } from '../../../persistence/loading-store/store'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '../../../../shared/workspace-layout/terminal-tab-types'
import { bindTerminalPaneStatusLifecycle } from './terminal-pane-status-lifecycle'

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const leaf = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const KEPT = `split:${leaf(1)}`
const REMOVED = `split:${leaf(2)}`
const RENAMED = `moved:${leaf(3)}`
const NO_LAYOUT = `unread:${leaf(4)}`

const tab = (id: string, worktreeId: string): TerminalTab => ({
  id,
  ptyId: null,
  worktreeId,
  title: id,
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: 0
})
const layout = (leafId: string): TerminalLayoutSnapshot => ({
  root: { type: 'leaf', leafId },
  activeLeafId: leafId,
  expandedLeafId: null
})

it('a restart drops only finished agents whose pane is known to be gone', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-restored-rows-'))
  try {
    await agentHookServer.start({ env: 'production', userDataPath })
    for (const [paneKey, worktreeId] of [
      [KEPT, 'repo::/a'],
      [REMOVED, 'repo::/a'],
      [RENAMED, 'folder:old-id'],
      [NO_LAYOUT, 'repo::/a']
    ]) {
      for (const event of ['UserPromptSubmit', 'Stop']) {
        const payload = { hook_event_name: event, session_id: paneKey, prompt: 'task' }
        const tabId = paneKey.split(':')[0]
        await postHookEvent(agentHookServer, {
          paneKey,
          tabId,
          worktreeId,
          env: 'production',
          payload
        })
      }
    }
    agentHookServer.stop()
    await agentHookServer.start({ env: 'production', userDataPath })

    const session = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        'repo::/a': [tab('split', 'repo::/a'), tab('unread', 'repo::/a')],
        'repo::/new-id': [tab('moved', 'repo::/new-id')]
      },
      terminalLayoutsByTabId: { split: layout(leaf(1)), moved: layout(leaf(3)) }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: placement reads only getWorkspaceSession.
    const store = { getWorkspaceSession: () => session } as unknown as Store
    bindTerminalPaneStatusLifecycle(undefined, store)

    const finished = agentHookServer
      .getStatusSnapshot()
      .filter((row) => row.state === 'done' && !row.providerSessionOnly)
      .map((row) => row.paneKey)
    expect(new Set(finished)).toEqual(new Set([KEPT, RENAMED, NO_LAYOUT]))
  } finally {
    agentHookServer.stop()
    rmSync(userDataPath, { recursive: true, force: true })
  }
})
