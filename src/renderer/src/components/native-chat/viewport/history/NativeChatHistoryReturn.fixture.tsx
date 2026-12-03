import { useCallback, useRef, useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { Button } from '@/components/ui/button'
import { NativeChatMessageList } from '../../NativeChatMessageList'
import { NativeChatPaneLifetime } from '../../pane/ownership/native-chat-pane-lifetime'
import { NativeChatViewTabContext } from '../../pane/ownership/native-chat-view-memory'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { NativeChatOlderPageResult } from './native-chat-pagination'
import { useAppStore } from '@/store'
import type { AgentSessionHistoryPage } from '../../../../../../shared/agent-session/agent-session-wire'
import { createReadOwner } from '../../session/structured/read/structured-agent-session-read-owner-create'
import {
  forgetStructuredReadOwner,
  getOrCreateStructuredReadOwner
} from '../../session/structured/read/structured-agent-session-read-owner-registry'

const HOME = 'history-return-workspace'
const START = Date.UTC(2026, 11, 3, 2)
const tabs: Tab[] = ['history-a', 'history-b'].map((id, index) => ({
  id,
  entityId: id,
  groupId: 'history-return-group',
  worktreeId: HOME,
  contentType: 'agent-session',
  label: index === 0 ? 'Research' : 'Another chat',
  customLabel: null,
  color: null,
  sortOrder: index,
  createdAt: START
}))

function rows(page: number, sparseOnly: boolean, warm: boolean): NativeChatMessage[] {
  const history: NativeChatMessage[] = Array.from(
    { length: page >= (warm ? 5 : 2) && !sparseOnly ? 24 : 0 },
    (_, index) => ({
      id: `history-${index}`,
      role: index % 2 === 0 ? 'user' : 'assistant',
      source: 'transcript',
      timestamp: START + index * 1000,
      blocks: [
        {
          type: 'text',
          text:
            index % 2 === 0
              ? `Review the earlier investigation step ${index + 1}.`
              : `Investigation step ${index + 1}: the source history remains available. Returning to this conversation should preserve the reading position and load enough messages to scroll normally.`
        }
      ]
    })
  )
  const childRows: NativeChatMessage[] = Array.from(
    { length: (warm ? 299 : 74) + page * 200 - history.length },
    (_, index) => ({
      id: `child-history-${index}`,
      role: 'assistant',
      source: 'transcript',
      agentId: 'worker-a',
      timestamp: START + 40_000,
      blocks: [{ type: 'text', text: 'A retained child-agent activity record.' }]
    })
  )
  return [
    ...history,
    ...childRows,
    {
      id: 'live-workers',
      role: 'assistant',
      source: 'transcript',
      timestamp: START + 50_000,
      blocks: [
        {
          type: 'subagent-group',
          groupId: 'research-workers',
          agents: [
            { id: 'worker-a', label: 'Review storage policy', state: 'working' },
            { id: 'worker-b', label: 'Check history paging', state: 'working' },
            { id: 'worker-c', label: 'Review renderer ownership', state: 'working' }
          ]
        }
      ]
    }
  ]
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function Chat({
  second,
  sparseOnly,
  noProgress,
  immediate,
  warm
}: {
  second: boolean
  sparseOnly: boolean
  noProgress: boolean
  immediate: boolean
  warm: boolean
}): React.JSX.Element {
  const [page, setPage] = useState(0)
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const nextPage = useRef(0)
  const pending = useRef<Promise<NativeChatOlderPageResult> | null>(null)
  const requests = useRef(0)
  const loadEarlier = useCallback(() => {
    if (pending.current) {
      return pending.current
    }
    requests.current += 1
    document.documentElement.dataset[second ? 'historyOtherRequests' : 'historyResearchRequests'] =
      String(requests.current)
    setLoadingEarlier(true)
    const request = (immediate ? Promise.resolve() : pause(40)).then(() => {
      if (!noProgress) {
        setPage(++nextPage.current)
      }
      setLoadingEarlier(false)
      pending.current = null
      return noProgress ? ('unchanged' as const) : ('applied' as const)
    })
    pending.current = request
    return request
  }, [noProgress, immediate, second])
  const tab = tabs[second ? 1 : 0]
  const session: NativeChatLiveSession = {
    messages: second
      ? [
          {
            id: 'other-chat',
            role: 'assistant',
            source: 'transcript',
            timestamp: START,
            blocks: [{ type: 'text', text: 'Another conversation is open.' }]
          }
        ]
      : rows(page, sparseOnly, warm),
    agent: 'codex',
    sessionId: tab.id,
    status: 'ready',
    readPhase: 'ready',
    readCurrent: true,
    hasMore: !second && page < (sparseOnly ? 6 : warm ? 8 : 3),
    loadingEarlier,
    olderHistoryGeneration: 0,
    initialHistoryAutoLoad: false,
    retainHistory: () => () => {},
    trimHistory: () => {},
    loadEarlier
  }
  return (
    <NativeChatViewTabContext value={{ tabId: tab.id, worktreeId: HOME }}>
      <NativeChatPaneLifetime isVisible conversationKey={tab.id}>
        <div
          data-history-return-page={page}
          data-history-return-requests={requests.current}
          data-history-return-raw-rows={session.messages.length}
          className="flex min-h-0 flex-1 flex-col"
        >
          <NativeChatMessageList session={session} isWorking={false} expandSignal={false} />
        </div>
      </NativeChatPaneLifetime>
    </NativeChatViewTabContext>
  )
}

function ReturnScene({
  sparseOnly = false,
  noProgress = false,
  immediate = false,
  warm = false
}: {
  sparseOnly?: boolean
  noProgress?: boolean
  immediate?: boolean
  warm?: boolean
}): React.JSX.Element {
  const [second, setSecond] = useState(false)
  return (
    <div className={`flex flex-col bg-chat-pane ${warm ? 'h-320' : 'h-160'}`}>
      <div className="flex shrink-0 gap-2 border-b border-border p-2">
        <Button data-history-tab="research" variant="ghost" onClick={() => setSecond(false)}>
          Research
        </Button>
        <Button data-history-tab="other" variant="ghost" onClick={() => setSecond(true)}>
          Another chat
        </Button>
      </div>
      <Chat
        key={second ? 'b' : 'a'}
        second={second}
        sparseOnly={sparseOnly}
        noProgress={noProgress}
        immediate={immediate}
        warm={warm}
      />
    </div>
  )
}

async function switchBack(frame: HTMLElement): Promise<void> {
  await pause(300)
  frame.querySelector<HTMLButtonElement>('[data-history-tab="other"]')?.click()
  await pause(100)
  frame.querySelector<HTMLButtonElement>('[data-history-tab="research"]')?.click()
  await pause(800)
}

export const sparseWarmReturn = defineFixture({
  width: 960,
  store: {
    unifiedTabsByWorktree: { [HOME]: tabs },
    settings: { ...getDefaultSettings('/fixture'), uiLanguage: 'en' }
  },
  setup: () => {
    delete document.documentElement.dataset.historyResearchRequests
    delete document.documentElement.dataset.historyOtherRequests
  },
  render: () => <ReturnScene />,
  interact: switchBack
})

export const boundedSparseReturn = defineFixture({
  ...sparseWarmReturn,
  render: () => <ReturnScene sparseOnly />
})

export const noProgressReturn = defineFixture({
  ...sparseWarmReturn,
  render: () => <ReturnScene noProgress />
})

export const cachedSparseReturn = defineFixture({
  ...sparseWarmReturn,
  render: () => <ReturnScene immediate />
})

function recordWarmOwnerTransition(): void {
  const key = 'fixture:actual-warm-owner'
  const owner = getOrCreateStructuredReadOwner(key, () => createReadOwner(key, key, null))
  const page: AgentSessionHistoryPage = {
    sessionId: key,
    epoch: 'fixture-epoch',
    direction: 'tail',
    items: Array.from({ length: 1500 }, (_, index) => ({
      itemId: `activity-${index + 1}`,
      sequence: index + 1,
      revision: 1,
      observedAt: START,
      body: { kind: 'status', text: 'Retained background activity' }
    })),
    removedItemIds: [],
    submissions: [],
    hasOlder: true,
    hasNewer: false,
    liveCursor: { epoch: 'fixture-epoch', sequence: 1500 },
    window: {
      oldest: { epoch: 'fixture-epoch', sequence: 1 },
      newest: { epoch: 'fixture-epoch', sequence: 1500 },
      nextCursor: { epoch: 'fixture-epoch', sequence: 1 }
    }
  }
  owner.publishCreated(page)
  const release = owner.retain()
  const deactivate = owner.activate({
    getState: useAppStore.getState,
    subscribeRetryNow: () => () => {},
    showsReplyText: true
  })
  owner.trimHistory()
  deactivate()
  release()
  const reopened = getOrCreateStructuredReadOwner(key, () => createReadOwner(key, key, null))
  const releaseReopened = reopened.retain()
  const deactivateReopened = reopened.activate({
    getState: useAppStore.getState,
    subscribeRetryNow: () => () => {},
    showsReplyText: true
  })
  const snapshot = reopened.getSnapshot()
  const proof = {
    reusedOwner: reopened === owner,
    rawRows: snapshot.state.items.length,
    hasOlder: snapshot.state.hasOlder,
    initialHistoryAutoLoad: snapshot.initialHistoryAutoLoad,
    olderHistoryGeneration: snapshot.olderHistoryGeneration
  }
  document.documentElement.dataset.historyWarmOwnerProof = JSON.stringify(proof)
  deactivateReopened()
  releaseReopened()
  reopened.dispose()
  forgetStructuredReadOwner(key, reopened)
  if (
    !proof.reusedOwner ||
    proof.rawRows !== 300 ||
    !proof.hasOlder ||
    proof.initialHistoryAutoLoad
  ) {
    throw new Error(`Warm-owner transition differs: ${JSON.stringify(proof)}`)
  }
}

export const warmTallReturn = defineFixture({
  ...sparseWarmReturn,
  setup: recordWarmOwnerTransition,
  render: () => <ReturnScene warm />
})

export const cancelledSparseReturn = defineFixture({
  ...sparseWarmReturn,
  render: () => <ReturnScene sparseOnly />,
  interact: async (frame) => {
    const started = performance.now()
    while (frame.querySelector('[data-history-return-page="3"]') === null) {
      if (performance.now() - started > 3000) {
        throw new Error('Sparse paging did not reach its first idle yield')
      }
      await pause(10)
    }
    frame.querySelector<HTMLButtonElement>('[data-history-tab="other"]')?.click()
    await pause(400)
    const requests = document.documentElement.dataset.historyResearchRequests
    if (requests !== '3') {
      throw new Error(`A hidden source kept loading: ${requests}`)
    }
  }
})
