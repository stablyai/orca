import { expect, it } from 'vitest'
import { resolveWorkerTabPlacement } from './worker-tab-placement'
import type { TabGroupLayoutNode } from '../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkerTabSurface } from '../../../shared/orchestration/workers/worker-tab-placement'

const leaf = (groupId: string) => ({ type: 'leaf' as const, groupId })
const coordinator = { sessionId: 'coordinator' }
const layout: TabGroupLayoutNode = {
  type: 'split',
  direction: 'vertical',
  first: {
    type: 'split',
    direction: 'horizontal',
    first: leaf('source'),
    second: leaf('right')
  },
  second: leaf('moved')
}
function place(creator: WorkerTabSurface, siblings: WorkerTabSurface[], tree = layout) {
  const tabs = [
    {
      id: 'chat',
      entityId: 'coordinator',
      groupId: 'source',
      contentType: 'agent-session' as const
    },
    { id: 'other', entityId: 'worker', groupId: 'source', contentType: 'agent-session' as const },
    { id: 'terminal', entityId: 'terminal', groupId: 'moved', contentType: 'terminal' as const }
  ]
  return resolveWorkerTabPlacement(
    { creator, siblings },
    tree,
    [
      { id: 'source', tabOrder: ['chat', 'other'] },
      { id: 'right', tabOrder: [] },
      { id: 'moved', tabOrder: ['terminal'] }
    ],
    tabs,
    {
      terminal: {
        root: { type: 'leaf', leafId: 'worker-leaf' },
        activeLeafId: null,
        expandedLeafId: null
      }
    }
  )
}

it('requires the creator in the drawn layout, even with an open sibling', () => {
  expect(place({ sessionId: 'absent' }, [{ terminalLeafId: 'worker-leaf' }])).toBeNull()
})
it('follows a sibling moved away from the right split', () => {
  expect(place(coordinator, [{ terminalLeafId: 'worker-leaf' }])).toEqual({
    targetGroupId: 'moved'
  })
})
it('skips siblings in the creator group and uses its right edge', () => {
  expect(place(coordinator, [{ sessionId: 'worker' }])).toEqual({ targetGroupId: 'right' })
})
it('creates a right split without activating it when only a lower neighbor exists', () => {
  expect(
    place(coordinator, [], {
      type: 'split',
      direction: 'vertical',
      first: leaf('source'),
      second: leaf('moved')
    })
  ).toEqual({ split: { sourceGroupId: 'source', splitDirection: 'right', activate: false } })
})
