// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  hasMultipleExecutionHosts,
  useAiVaultPanelCollapsedGroups,
  type AiVaultCollapsibleGroup
} from './ai-vault-panel-transient-state'
import {
  AI_VAULT_VIEW_OPTIONS_STORAGE_KEY,
  readAiVaultViewOptions
} from './ai-vault-view-options-persistence'
import { useAiVaultPanelScope } from './use-ai-vault-panel-scope'

function group(
  key: string,
  label: string | null,
  hostIds: readonly ExecutionHostId[]
): AiVaultCollapsibleGroup {
  return {
    key,
    label,
    sessions: hostIds.map((executionHostId) => ({ executionHostId }))
  }
}

function renderPanelCollapse(initialGroups: readonly AiVaultCollapsibleGroup[], local = false) {
  const renderedCollapsedGroups: ReadonlySet<string>[] = []
  const hook = renderHook(
    ({ groups }: { groups: readonly AiVaultCollapsibleGroup[] }) => {
      const panelScope = useAiVaultPanelScope({
        activeProjectKey: null,
        activeWorktreePath: null,
        local
      })
      const collapse = useAiVaultPanelCollapsedGroups(panelScope, groups)
      renderedCollapsedGroups.push(new Set(collapse.collapsedGroups))
      return collapse
    },
    { initialProps: { groups: initialGroups } }
  )
  return { ...hook, renderedCollapsedGroups }
}

describe('hasMultipleExecutionHosts', () => {
  it('returns true only when labeled groups span two or more execution hosts', () => {
    expect(hasMultipleExecutionHosts([])).toBe(false)
    expect(
      hasMultipleExecutionHosts([group('a', 'Repo A', ['local']), group('b', 'Repo B', ['local'])])
    ).toBe(false)
    expect(
      hasMultipleExecutionHosts([
        group('a', 'Repo A', ['local']),
        group('b', 'Repo B', ['ssh:devbox'])
      ])
    ).toBe(true)
    expect(
      hasMultipleExecutionHosts([group('mixed', 'Shared Repo', ['local', 'runtime:env-1'])])
    ).toBe(true)
    expect(
      hasMultipleExecutionHosts([group('search-results', null, ['local', 'ssh:devbox'])])
    ).toBe(false)
  })
})

describe('useAiVaultPanelCollapsedGroups', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  afterEach(cleanup)

  it('keeps single-host sidebar groups expanded by default and toggles them normally', () => {
    const groups = [group('single:a', 'Repo A', ['local']), group('single:b', 'Repo B', ['local'])]
    const { result } = renderPanelCollapse(groups)

    expect(result.current.collapsedGroups.has('single:a')).toBe(false)
    expect(result.current.collapsedGroups.has('single:b')).toBe(false)

    act(() => result.current.toggleGroup('single:a'))
    expect(result.current.collapsedGroups.has('single:a')).toBe(true)
    expect(result.current.collapsedGroups.has('single:b')).toBe(false)

    act(() => result.current.toggleGroup('single:a'))
    expect(result.current.collapsedGroups.has('single:a')).toBe(false)
  })

  it('starts multi-host sidebar groups collapsed on the first frame and expands on first click', () => {
    const groups = [
      group('multi:a', 'Repo A', ['local']),
      group('multi:b', 'Repo B', ['ssh:devbox'])
    ]
    const { result, renderedCollapsedGroups } = renderPanelCollapse(groups)

    expect(renderedCollapsedGroups[0]?.has('multi:a')).toBe(true)
    expect(renderedCollapsedGroups[0]?.has('multi:b')).toBe(true)
    expect(result.current.collapsedGroups.has('multi:a')).toBe(true)
    expect(result.current.collapsedGroups.has('multi:b')).toBe(true)

    act(() => result.current.toggleGroup('multi:a'))
    expect(result.current.collapsedGroups.has('multi:a')).toBe(false)
    expect(result.current.collapsedGroups.has('multi:b')).toBe(true)

    act(() => result.current.toggleGroup('multi:a'))
    expect(result.current.collapsedGroups.has('multi:a')).toBe(true)
  })

  it('keeps an expanded group open across new groups and sidebar unmount/remount while collapsing newly arriving ones', () => {
    const initialGroups = [
      group('persist:a', 'Repo A', ['local']),
      group('persist:b', 'Repo B', ['ssh:devbox'])
    ]
    const firstMount = renderPanelCollapse(initialGroups)
    act(() => firstMount.result.current.toggleGroup('persist:a'))
    expect(firstMount.result.current.collapsedGroups.has('persist:a')).toBe(false)

    const updatedGroups = [...initialGroups, group('persist:c', 'Repo C', ['runtime:env-1'])]
    firstMount.rerender({ groups: updatedGroups })
    expect(firstMount.result.current.collapsedGroups.has('persist:a')).toBe(false)
    expect(firstMount.result.current.collapsedGroups.has('persist:b')).toBe(true)
    expect(firstMount.result.current.collapsedGroups.has('persist:c')).toBe(true)

    firstMount.unmount()

    const remount = renderPanelCollapse(updatedGroups)
    expect(remount.result.current.collapsedGroups.has('persist:a')).toBe(false)
    expect(remount.result.current.collapsedGroups.has('persist:b')).toBe(true)
    expect(remount.result.current.collapsedGroups.has('persist:c')).toBe(true)
  })

  it('collapses untouched single-host groups when switching to multiple hosts while preserving explicit user overrides', () => {
    const singleHostGroups = [
      group('transition:untouched', 'Untouched', ['local']),
      group('transition:explicit', 'Explicit', ['local'])
    ]
    const { result, rerender } = renderPanelCollapse(singleHostGroups)

    // Collapse then expand explicitly to record an explicit expanded preference.
    act(() => result.current.toggleGroup('transition:explicit'))
    act(() => result.current.toggleGroup('transition:explicit'))
    expect(result.current.collapsedGroups.has('transition:explicit')).toBe(false)

    const multiHostGroups = [...singleHostGroups, group('transition:remote', 'Remote', ['ssh:dev'])]
    rerender({ groups: multiHostGroups })
    expect(result.current.collapsedGroups.has('transition:untouched')).toBe(true)
    expect(result.current.collapsedGroups.has('transition:explicit')).toBe(false)
    expect(result.current.collapsedGroups.has('transition:remote')).toBe(true)

    rerender({ groups: singleHostGroups })
    expect(result.current.collapsedGroups.has('transition:untouched')).toBe(false)
    expect(result.current.collapsedGroups.has('transition:explicit')).toBe(false)
  })

  it('keeps /resume dialog (local = true) groups expanded even across multiple hosts', () => {
    const groups = [
      group('dialog:a', 'Repo A', ['local']),
      group('dialog:b', 'Repo B', ['ssh:devbox'])
    ]
    const { result } = renderPanelCollapse(groups, true)

    expect(result.current.collapsedGroups.has('dialog:a')).toBe(false)
    expect(result.current.collapsedGroups.has('dialog:b')).toBe(false)

    act(() => result.current.toggleGroup('dialog:a'))
    expect(result.current.collapsedGroups.has('dialog:a')).toBe(true)
    expect(result.current.collapsedGroups.has('dialog:b')).toBe(false)
  })

  it('leaves unlabeled search results unaffected even when hits span multiple hosts', () => {
    const searchGroups = [group('search-results', null, ['local', 'ssh:devbox'])]
    const { result } = renderPanelCollapse(searchGroups)

    expect(result.current.collapsedGroups.has('search-results')).toBe(false)
  })

  it('evicts unlisted overrides before listed ones and enforces the 512-entry cap consistently across memory and storage for expandedGroups', () => {
    const firstMount = renderPanelCollapse([
      group('cap:evictable', 'Evictable', ['local']),
      group('cap:listed-keep', 'Listed Keep', ['ssh:devbox'])
    ])

    act(() => {
      firstMount.result.current.toggleGroup('cap:evictable')
      firstMount.result.current.toggleGroup('cap:listed-keep')
    })
    expect(firstMount.result.current.collapsedGroups.has('cap:evictable')).toBe(false)
    expect(firstMount.result.current.collapsedGroups.has('cap:listed-keep')).toBe(false)

    const initialBatch = Array.from({ length: 511 }, (_, index) =>
      group(`cap:b-${index}`, `Batch ${index}`, [index === 0 ? 'local' : 'ssh:devbox'])
    )
    firstMount.rerender({
      groups: [group('cap:listed-keep', 'Listed Keep', ['ssh:devbox']), ...initialBatch]
    })

    act(() => {
      for (const item of initialBatch) {
        firstMount.result.current.toggleGroup(item.key)
      }
    })

    expect(firstMount.result.current.collapsedGroups.has('cap:listed-keep')).toBe(false)
    expect(firstMount.result.current.collapsedGroups.has('cap:b-0')).toBe(false)
    expect(firstMount.result.current.collapsedGroups.has('cap:b-510')).toBe(false)

    const storedAtCap = readAiVaultViewOptions()
    expect(storedAtCap.expandedGroups).toHaveLength(512)
    expect(storedAtCap.expandedGroups[0]).toBe('cap:listed-keep')
    expect(storedAtCap.expandedGroups[511]).toBe('cap:b-510')
    expect(storedAtCap.expandedGroups).not.toContain('cap:evictable')

    firstMount.unmount()

    const remountAtCap = renderPanelCollapse([
      group('cap:evictable', 'Evictable', ['local']),
      group('cap:listed-keep', 'Listed Keep', ['ssh:devbox']),
      ...initialBatch
    ])
    expect(remountAtCap.result.current.collapsedGroups.has('cap:listed-keep')).toBe(false)
    expect(remountAtCap.result.current.collapsedGroups.has('cap:b-0')).toBe(false)
    expect(remountAtCap.result.current.collapsedGroups.has('cap:b-510')).toBe(false)
    expect(remountAtCap.result.current.collapsedGroups.has('cap:evictable')).toBe(true)

    const overflowBatch = Array.from({ length: 4 }, (_, index) =>
      group(`cap:b-${511 + index}`, `Batch ${511 + index}`, ['ssh:devbox'])
    )
    const allListed = [
      group('cap:listed-keep', 'Listed Keep', ['ssh:devbox']),
      ...initialBatch,
      ...overflowBatch
    ]
    remountAtCap.rerender({ groups: allListed })

    act(() => {
      for (const item of overflowBatch) {
        remountAtCap.result.current.toggleGroup(item.key)
      }
    })

    // Mounted state must immediately match the 512-entry LRU cap persisted to storage.
    expect(remountAtCap.result.current.collapsedGroups.has('cap:listed-keep')).toBe(true)
    expect(remountAtCap.result.current.collapsedGroups.has('cap:b-0')).toBe(true)
    expect(remountAtCap.result.current.collapsedGroups.has('cap:b-2')).toBe(true)
    expect(remountAtCap.result.current.collapsedGroups.has('cap:b-3')).toBe(false)
    expect(remountAtCap.result.current.collapsedGroups.has('cap:b-514')).toBe(false)

    const storedAfterOverflow = readAiVaultViewOptions()
    expect(storedAfterOverflow.expandedGroups).toHaveLength(512)
    expect(storedAfterOverflow.expandedGroups[0]).toBe('cap:b-3')
    expect(storedAfterOverflow.expandedGroups[511]).toBe('cap:b-514')
    expect(storedAfterOverflow.expandedGroups).not.toContain('cap:listed-keep')

    remountAtCap.unmount()

    const remountAfterOverflow = renderPanelCollapse(allListed)
    expect(remountAfterOverflow.result.current.collapsedGroups.has('cap:listed-keep')).toBe(true)
    expect(remountAfterOverflow.result.current.collapsedGroups.has('cap:b-0')).toBe(true)
    expect(remountAfterOverflow.result.current.collapsedGroups.has('cap:b-2')).toBe(true)
    expect(remountAfterOverflow.result.current.collapsedGroups.has('cap:b-3')).toBe(false)
    expect(remountAfterOverflow.result.current.collapsedGroups.has('cap:b-514')).toBe(false)
  })

  it('evicts unlisted overrides before listed ones and enforces the 512-entry cap consistently across memory and storage for collapsedGroups', () => {
    const firstMount = renderPanelCollapse([
      group('cap:evictable', 'Evictable', ['local']),
      group('cap:listed-keep', 'Listed Keep', ['local'])
    ])

    act(() => {
      firstMount.result.current.toggleGroup('cap:evictable')
      firstMount.result.current.toggleGroup('cap:listed-keep')
    })
    expect(firstMount.result.current.collapsedGroups.has('cap:evictable')).toBe(true)
    expect(firstMount.result.current.collapsedGroups.has('cap:listed-keep')).toBe(true)

    const initialBatch = Array.from({ length: 511 }, (_, index) =>
      group(`cap:c-${index}`, `Batch ${index}`, ['local'])
    )
    firstMount.rerender({
      groups: [group('cap:listed-keep', 'Listed Keep', ['local']), ...initialBatch]
    })

    act(() => {
      for (const item of initialBatch) {
        firstMount.result.current.toggleGroup(item.key)
      }
    })

    expect(firstMount.result.current.collapsedGroups.has('cap:listed-keep')).toBe(true)
    expect(firstMount.result.current.collapsedGroups.has('cap:c-0')).toBe(true)
    expect(firstMount.result.current.collapsedGroups.has('cap:c-510')).toBe(true)

    const storedAtCap = readAiVaultViewOptions()
    expect(storedAtCap.collapsedGroups).toHaveLength(512)
    expect(storedAtCap.collapsedGroups[0]).toBe('cap:listed-keep')
    expect(storedAtCap.collapsedGroups[511]).toBe('cap:c-510')
    expect(storedAtCap.collapsedGroups).not.toContain('cap:evictable')

    firstMount.unmount()

    const remountAtCap = renderPanelCollapse([
      group('cap:evictable', 'Evictable', ['local']),
      group('cap:listed-keep', 'Listed Keep', ['local']),
      ...initialBatch
    ])
    expect(remountAtCap.result.current.collapsedGroups.has('cap:listed-keep')).toBe(true)
    expect(remountAtCap.result.current.collapsedGroups.has('cap:c-0')).toBe(true)
    expect(remountAtCap.result.current.collapsedGroups.has('cap:c-510')).toBe(true)
    expect(remountAtCap.result.current.collapsedGroups.has('cap:evictable')).toBe(false)

    const overflowBatch = Array.from({ length: 4 }, (_, index) =>
      group(`cap:c-${511 + index}`, `Batch ${511 + index}`, ['local'])
    )
    const allListed = [
      group('cap:listed-keep', 'Listed Keep', ['local']),
      ...initialBatch,
      ...overflowBatch
    ]
    remountAtCap.rerender({ groups: allListed })

    act(() => {
      for (const item of overflowBatch) {
        remountAtCap.result.current.toggleGroup(item.key)
      }
    })

    expect(remountAtCap.result.current.collapsedGroups.has('cap:listed-keep')).toBe(false)
    expect(remountAtCap.result.current.collapsedGroups.has('cap:c-0')).toBe(false)
    expect(remountAtCap.result.current.collapsedGroups.has('cap:c-2')).toBe(false)
    expect(remountAtCap.result.current.collapsedGroups.has('cap:c-3')).toBe(true)
    expect(remountAtCap.result.current.collapsedGroups.has('cap:c-514')).toBe(true)

    const storedAfterOverflow = readAiVaultViewOptions()
    expect(storedAfterOverflow.collapsedGroups).toHaveLength(512)
    expect(storedAfterOverflow.collapsedGroups[0]).toBe('cap:c-3')
    expect(storedAfterOverflow.collapsedGroups[511]).toBe('cap:c-514')
    expect(storedAfterOverflow.collapsedGroups).not.toContain('cap:listed-keep')

    remountAtCap.unmount()

    const remountAfterOverflow = renderPanelCollapse(allListed)
    expect(remountAfterOverflow.result.current.collapsedGroups.has('cap:listed-keep')).toBe(false)
    expect(remountAfterOverflow.result.current.collapsedGroups.has('cap:c-0')).toBe(false)
    expect(remountAfterOverflow.result.current.collapsedGroups.has('cap:c-2')).toBe(false)
    expect(remountAfterOverflow.result.current.collapsedGroups.has('cap:c-3')).toBe(true)
    expect(remountAfterOverflow.result.current.collapsedGroups.has('cap:c-514')).toBe(true)
  })

  it('preserves previously persisted collapsedGroups and expands them on first click across multiple hosts', () => {
    window.localStorage.setItem(
      AI_VAULT_VIEW_OPTIONS_STORAGE_KEY,
      JSON.stringify({ collapsedGroups: ['legacy:a', 'legacy:stay'] })
    )
    const multiHostGroups = [
      group('legacy:a', 'Repo A', ['local']),
      group('legacy:stay', 'Repo Stay', ['local']),
      group('legacy:b', 'Repo B', ['ssh:devbox'])
    ]
    const { result, rerender } = renderPanelCollapse(multiHostGroups)

    expect(result.current.collapsedGroups.has('legacy:a')).toBe(true)
    expect(result.current.collapsedGroups.has('legacy:stay')).toBe(true)
    expect(result.current.collapsedGroups.has('legacy:b')).toBe(true)

    act(() => result.current.toggleGroup('legacy:a'))
    expect(result.current.collapsedGroups.has('legacy:a')).toBe(false)
    expect(result.current.collapsedGroups.has('legacy:stay')).toBe(true)
    expect(result.current.collapsedGroups.has('legacy:b')).toBe(true)

    const stored = readAiVaultViewOptions()
    expect(stored.collapsedGroups).toEqual(['legacy:stay'])
    expect(stored.expandedGroups).toEqual(['legacy:a'])

    rerender({
      groups: [
        group('legacy:a', 'Repo A', ['local']),
        group('legacy:stay', 'Repo Stay', ['local']),
        group('legacy:untouched', 'Repo Untouched', ['local'])
      ]
    })
    expect(result.current.collapsedGroups.has('legacy:a')).toBe(false)
    expect(result.current.collapsedGroups.has('legacy:stay')).toBe(true)
    expect(result.current.collapsedGroups.has('legacy:untouched')).toBe(false)
  })
})
