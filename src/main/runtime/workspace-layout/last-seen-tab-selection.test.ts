import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { RemoteServerPureClientPartitions } from './remote-server-pure-client-partitions'

const ENV_ID = 'env-selection'
const WORKSPACE = 'repo-r::/srv/ws-1'

function published(names: readonly string[]): PublishedWorkspaceLayout {
  return {
    worktreeId: WORKSPACE,
    groups: [{ id: 'g-1', tabIds: [...names] }],
    tabs: names.map((name, index) => {
      const leafId = `${index}1111111-1111-4111-8111-111111111111`
      return {
        id: name,
        kind: 'terminal' as const,
        entityId: name,
        executionHostId: 'local' as const,
        createdAt: index,
        customTitle: name,
        color: null,
        terminal: { root: { type: 'leaf' as const, leafId }, panes: [{ leafId }] }
      }
    }),
    editorFiles: [],
    browserTabs: []
  }
}

it('a relaunch shows the tab last shown, or the one before it once that is gone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-tab-selection-'))
  const start = async (): Promise<RemoteServerPureClientPartitions> => {
    const partitions = new RemoteServerPureClientPartitions()
    partitions.initialize(dir)
    await partitions.ready()
    return partitions
  }
  const group = (partitions: RemoteServerPureClientPartitions) =>
    partitions.readLastSeenSession(toRuntimeExecutionHostId(ENV_ID))?.tabGroups?.[WORKSPACE]?.[0]
  try {
    const first = await start()
    first.setHandoverSettled(ENV_ID, true, { [WORKSPACE]: published(['a', 'b', 'c']) })
    const [, b, c] = group(first)?.tabOrder ?? []
    first.applyDesktopOverlayPatch(ENV_ID, 'main', {
      tabSelectionSet: {
        [WORKSPACE]: {
          activeGroupId: 'g-1',
          groups: { 'g-1': { activeTabId: c!, recentTabIds: [b!, c!] } }
        }
      }
    })
    first.dispose()

    const second = await start()
    expect(group(second)?.activeTabId).toBe(c)
    second.setHandoverSettled(ENV_ID, true, { [WORKSPACE]: published(['a', 'b']) })
    second.dispose()

    const third = await start()
    expect(group(third)?.activeTabId).toBe(b)
    third.dispose()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
