import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { replaceTabBuckets } from '@/store/record-transitions/keyed-record-transitions'
import { makeUnifiedTab } from '../../tabs/tab-group.test-fixture'

// #79387 left the saved workspace ownership inputs incomplete on every store write.
it('does no agent status work on unrelated writes after an editor tab edit', () => {
  vi.useFakeTimers()
  const { unifiedTabsByWorktree, sortEpoch } = useAppStore.getState()
  const editor = makeUnifiedTab({
    id: 'source',
    groupId: 'g',
    worktreeId: 'wt',
    contentType: 'editor'
  })
  let reads = 0
  let publications = 0
  const tab = {
    ...editor,
    get contentType() {
      reads++
      return editor.contentType
    }
  }
  const stop = subscribeAppStoreKeys(['agentStatusByPaneKey'], () => {
    publications++
  })
  try {
    useAppStore.setState({
      unifiedTabsByWorktree: replaceTabBuckets(unifiedTabsByWorktree, [['wt', [tab]]])
    })
    reads = 0
    publications = 0
    useAppStore.setState({ sortEpoch: sortEpoch + 1 })
    expect({ reads, publications }).toEqual({ reads: 0, publications: 0 })
  } finally {
    stop()
    useAppStore.setState({ unifiedTabsByWorktree, sortEpoch })
    vi.useRealTimers()
  }
})
