// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { useAppStoreWithHostStatusesWhen } from '@/store/slices/runtime-status/views/use-app-store-with-host-statuses'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  SourceControlScopeProvider,
  type SourceControlScope
} from '@/components/right-sidebar/source-control/panel/worktree-scope'

function getGc(): () => void {
  const bun: unknown = Reflect.get(globalThis, 'Bun')
  if (typeof bun === 'object' && bun !== null) {
    const bunGc: unknown = Reflect.get(bun, 'gc')
    if (typeof bunGc === 'function') {
      return () => {
        Reflect.apply(bunGc, bun, [true])
      }
    }
  }
  if (typeof globalThis.gc === 'function') {
    return () => {
      globalThis.gc?.()
    }
  }
  throw new Error('GC hook unavailable; run with --expose-gc or Bun')
}

async function collectGarbage(): Promise<void> {
  const gc = getGc()
  // Yield across task turns so ECMAScript KeepDuringJob / ClearKeptObjects releases WeakRefs.
  for (let i = 0; i < 4; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    gc()
  }
}

function makeOwner(i: number): SourceControlScope {
  const worktreeId = `repo-1::/tmp/wt-${i}`
  const wt = makeWorktree({ id: worktreeId, repoId: 'repo-1', path: `/tmp/wt-${i}` })
  return {
    worktreeId,
    repoId: 'repo-1',
    executionHostId: 'local',
    placementWorkspaceId: 'folder:bot-home',
    attachedAt: 1,
    worktree: wt,
    repo: {
      id: 'repo-1',
      path: '/tmp/repo-1',
      displayName: 'repo-1',
      badgeColor: '#000',
      addedAt: 1
    }
  }
}

function LeafReader() {
  const count = useAppStateValue((s) => s.repos.length)
  return <span data-testid="count">{count}</span>
}

function ConditionalHostReader({
  enabled,
  fallback,
  onSelect
}: {
  enabled: boolean
  fallback: { tag: string }
  onSelect?: (value: { tag: string }) => void
}) {
  const value = useAppStoreWithHostStatusesWhen(
    enabled,
    (state) => {
      const next = { tag: `repos:${state.repos.length}` }
      onSelect?.(next)
      return next
    },
    fallback,
    (a, b) => a.tag === b.tag
  )
  return <span data-testid="conditional">{value.tag}</span>
}

const initialRepos = useAppStore.getState().repos
const initialSleeping = useAppStore.getState().sleepingAgentSessionsByPaneKey

afterEach(() => {
  cleanup()
  act(() => {
    useAppStore.setState({
      repos: initialRepos,
      sleepingAgentSessionsByPaneKey: initialSleeping
    })
  })
})

describe('SourceControlScopeProvider retained view invariants', () => {
  it('releases superseded AppState generations while inactive and freezes selected values until resumed', async () => {
    const owners = [makeOwner(0), makeOwner(1), makeOwner(2)]
    const activeFlags = [true, true, true]

    act(() => {
      useAppStore.setState({
        repos: [
          {
            id: 'repo-1',
            path: '/tmp/repo-1',
            displayName: 'repo-1',
            badgeColor: '#000',
            addedAt: 1
          }
        ]
      })
    })

    const renderAll = () => (
      <>
        {owners.map((owner, idx) => (
          <SourceControlScopeProvider
            key={owner.worktreeId}
            owner={owner}
            active={activeFlags[idx]}
          >
            <LeafReader />
          </SourceControlScopeProvider>
        ))}
      </>
    )

    const { rerender, unmount, getAllByTestId } = render(renderAll())
    const weakGenerations: WeakRef<object>[] = []

    for (let i = 0; i < owners.length; i++) {
      const marker = {
        paneKey: `gen-${i}`,
        tabId: `tab-${i}`,
        worktreeId: owners[i].worktreeId,
        agent: 'claude' as const,
        providerSession: { key: 'session_id' as const, id: `session-${i}` },
        prompt: '',
        state: 'done' as const,
        capturedAt: i + 1,
        updatedAt: i + 1
      }
      weakGenerations.push(new WeakRef(marker))
      act(() => {
        useAppStore.setState({
          sleepingAgentSessionsByPaneKey: { [`gen-${i}`]: marker }
        })
      })
      activeFlags[i] = false
      // Rerender already uses act. An in-loop callback pins the marker via React's debug stack.
      rerender(renderAll())
    }

    act(() => {
      useAppStore.setState({
        sleepingAgentSessionsByPaneKey: {},
        repos: [
          {
            id: 'repo-1',
            path: '/tmp/repo-1',
            displayName: 'repo-1',
            badgeColor: '#000',
            addedAt: 1
          },
          {
            id: 'repo-2',
            path: '/tmp/repo-2',
            displayName: 'repo-2',
            badgeColor: '#000',
            addedAt: 2
          }
        ]
      })
    })

    // Inactive sections keep their frozen selection without reacting to live mutations.
    expect(getAllByTestId('count')[0].textContent).toBe('1')

    await collectGarbage()
    expect(weakGenerations.filter((ref) => ref.deref() !== undefined)).toHaveLength(0)

    // Resuming immediately observes live state again.
    activeFlags[0] = true
    act(() => {
      rerender(renderAll())
    })
    expect(getAllByTestId('count')[0].textContent).toBe('2')

    unmount()
  })

  it('updates fallback and releases previous selection when useAppStoreWithHostStatusesWhen disables', async () => {
    let selectedRef: WeakRef<object> | null = null
    const captureOnce = (value: { tag: string }) => {
      if (!selectedRef) {
        selectedRef = new WeakRef(value)
      }
    }
    const { rerender, unmount, getByTestId } = render(
      <ConditionalHostReader enabled={true} fallback={{ tag: 'off-1' }} onSelect={captureOnce} />
    )
    expect(getByTestId('conditional').textContent).toBe('repos:0')
    expect(selectedRef).not.toBeNull()

    rerender(<ConditionalHostReader enabled={false} fallback={{ tag: 'off-1' }} />)
    expect(getByTestId('conditional').textContent).toBe('off-1')

    rerender(<ConditionalHostReader enabled={false} fallback={{ tag: 'off-2' }} />)
    expect(getByTestId('conditional').textContent).toBe('off-2')

    // After two disabled renders both React's current and alternate fibers hold fallbacks; selection must be GC'd.
    await collectGarbage()
    expect(selectedRef!.deref()).toBeUndefined()

    unmount()
  })
})
