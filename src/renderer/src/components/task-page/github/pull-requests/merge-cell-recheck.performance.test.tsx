// @vitest-environment happy-dom
// Guards #71654: rendering open PR merge cells with unknown mergeability performs
// zero unprompted GitHub recheck RPCs across N and 10N pull requests over time.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, it, vi } from 'vitest'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  countIo,
  expectIoAtScale,
  wrapIo
} from '../../../../../../shared/testing/operation-count.test-support'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import type { TaskPageGitHubWorkItemMutationRunner } from '../mutations/task-page-github-work-item-mutation-types'
import { PRMergeCell } from './MergeCell'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async () => {
  const { wrapIo } = await import('../../../../../../shared/testing/operation-count.test-support')
  return {
    callRuntimeRpc: wrapIo('rpc', async (_target: unknown, method: string) =>
      method === 'github.getWorkItem'
        ? {
            item: {
              mergeable: 'UNKNOWN',
              mergeStateStatus: 'UNKNOWN'
            }
          }
        : {}
    )
  }
})

const REPO: Repo = {
  id: 'repo-1',
  path: '/fixture/repo',
  displayName: 'orca',
  badgeColor: '#000000',
  addedAt: 1
}

const SOURCE_CONTEXT: TaskSourceContext = {
  kind: 'task-source',
  provider: 'github',
  projectId: 'proj-1',
  hostId: 'runtime:remote-1',
  repoId: 'repo-1'
}

const DECLINE_CONFIRM = async (): Promise<boolean> => false

const MUTATION: TaskPageGitHubWorkItemMutationRunner = {
  run: async () => 'confirmed',
  isIntentPending: () => false
}

function makeUnknownMergeabilityPRs(count: number): GitHubWorkItem[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `pr-${index + 1}`,
    repoId: 'repo-1',
    type: 'pr',
    number: index + 1,
    title: `Pull request ${index + 1}`,
    state: 'open',
    url: `https://github.com/stablyai/orca/pull/${index + 1}`,
    labels: [],
    updatedAt: '2026-12-16T00:00:00Z',
    author: 'alice',
    headSha: `sha-${index + 1}`,
    mergeable: 'UNKNOWN',
    mergeStateStatus: 'UNKNOWN'
  }))
}

describe('PR mergeability recheck operation-count contract (#71654)', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('issues zero GitHub recheck RPCs while displaying N and 10N unknown-mergeability PR cells', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('IntersectionObserver', undefined)
    const visibleRect = new DOMRect(10, 10, 120, 24)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(visibleRect)
    const io = countIo()
    try {
      await expectIoAtScale(
        (size) => {
          useAppStore.setState(useAppStore.getInitialState(), true)
          useAppStore.setState({
            repos: [REPO],
            settings: { ...getDefaultSettings('/fixture'), activeRuntimeEnvironmentId: 'remote-1' }
          })
          const getWorkItem = wrapIo('rpc', async () => ({
            ok: true,
            item: { mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' }
          }))
          Object.assign(window, {
            api: {
              gh: {
                getWorkItem,
                mergePR: async () => ({ ok: true }),
                setPRAutoMerge: async () => ({ ok: true })
              }
            }
          })
          const state: { items: GitHubWorkItem[]; view: ReturnType<typeof render> | null } = {
            items: makeUnknownMergeabilityPRs(size),
            view: null
          }
          return state
        },
        async (state) => {
          state.view = render(
            <ConfirmationDialogContext.Provider value={DECLINE_CONFIRM}>
              <TooltipProvider>
                <div>
                  {state.items.map((item) => (
                    <PRMergeCell
                      key={item.id}
                      item={item}
                      repo={REPO}
                      sourceContext={SOURCE_CONTEXT}
                      workItemMutation={MUTATION}
                    />
                  ))}
                </div>
              </TooltipProvider>
            </ConfirmationDialogContext.Provider>
          )
          await act(async () => {
            await vi.advanceTimersByTimeAsync(10 * 60_000)
          })
        },
        {
          n: 2,
          ceiling: { fs: 0, rpc: 0, sql: 0 },
          io,
          cleanup: (state) => {
            state.view?.unmount()
          }
        }
      )
    } finally {
      io.restore()
    }
  })
})
