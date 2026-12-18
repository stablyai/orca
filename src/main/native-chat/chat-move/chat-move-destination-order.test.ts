import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { workspaceLifecycleKey } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import { WorkspaceLifecycleQueue } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-queue'
import { holdOffArrivals } from '../../runtime/workspaces/lifecycle/workspace-arrival-fence'
import { inDestinationLifecycleOrder } from './chat-move-destination-order'

const DESTINATION: Parameters<typeof inDestinationLifecycleOrder>[1] = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  workspaceId: 'repo-1::/wt'
}
const KEY = workspaceLifecycleKey(LOCAL_EXECUTION_HOST_ID, DESTINATION.workspaceId)
const DELETE = { key: 'plain', force: false, label: 'repo-1::/wt' }

function gate() {
  let open!: () => void
  const opened = new Promise<void>((resolve) => (open = resolve))
  return { opened, open }
}

describe('inDestinationLifecycleOrder', () => {
  it('refuses the commit while the destination is being removed', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const removal = gate()
    const removed = queue.submit(KEY, {
      kind: 'delete',
      run: () => removal.opened,
      delete: DELETE
    })
    let committed = false
    const result = await inDestinationLifecycleOrder(queue, DESTINATION, async () => {
      committed = true
      return 'moved'
    })
    removal.open()
    await removed
    expect(result).toBeNull()
    expect(committed).toBe(false)
  })

  it('holds a removal sent during the commit until the commit is done', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const log: string[] = []
    const commit = gate()
    const moving = inDestinationLifecycleOrder(queue, DESTINATION, async () => {
      log.push('commit start')
      await commit.opened
      log.push('commit end')
      return 'moved'
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const removed = queue.submit(KEY, {
      kind: 'delete',
      run: async () => void log.push('delete'),
      delete: DELETE
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    commit.open()
    expect(await moving).toBe('moved')
    await removed
    expect(log).toEqual(['commit start', 'commit end', 'delete'])
  })

  it('refuses the commit while a folder row removal holds the destination, with no queue', async () => {
    const folder: typeof DESTINATION = {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      workspaceId: 'folder:fw-1'
    }
    const release = await holdOffArrivals(folder.workspaceId)
    let committed = false
    const commit = async () => {
      committed = true
      return 'moved'
    }
    expect(await inDestinationLifecycleOrder(null, folder, commit)).toBeNull()
    expect(committed).toBe(false)
    release()
    expect(await inDestinationLifecycleOrder(null, folder, commit)).toBe('moved')
  })

  it('holds a folder row removal until a running commit is done, with no queue', async () => {
    const folder: typeof DESTINATION = {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      workspaceId: 'folder:fw-2'
    }
    const log: string[] = []
    const commit = gate()
    const moving = inDestinationLifecycleOrder(null, folder, async () => {
      log.push('commit start')
      await commit.opened
      log.push('commit end')
      return 'moved'
    })
    const removing = holdOffArrivals(folder.workspaceId).then((release) => {
      log.push('delete')
      release()
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(log).toEqual(['commit start'])
    commit.open()
    expect(await moving).toBe('moved')
    await removing
    expect(log).toEqual(['commit start', 'commit end', 'delete'])
  })
})
