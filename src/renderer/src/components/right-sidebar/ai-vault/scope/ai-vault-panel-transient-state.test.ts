// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  hasMultipleExecutionHosts,
  useAiVaultPanelCollapsedGroups,
  type AiVaultCollapsibleGroup
} from './ai-vault-panel-transient-state'
import { AI_VAULT_VIEW_OPTIONS_STORAGE_KEY } from './ai-vault-view-options-persistence'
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
  return renderHook(
    ({ groups }: { groups: readonly AiVaultCollapsibleGroup[] }) => {
      const panelScope = useAiVaultPanelScope({
        activeProjectKey: null,
        activeWorktreePath: null,
        local
      })
      return useAiVaultPanelCollapsedGroups(panelScope, groups)
    },
    { initialProps: { groups: initialGroups } }
  )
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
    const { result } = renderPanelCollapse(groups)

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

  it('never evicts currently listed group overrides when exceeding the 512-entry cap', () => {
    const { result, rerender } = renderPanelCollapse([
      group('cap:evictable', 'Evictable', ['local']),
      group('cap:listed-keep', 'Listed Keep', ['ssh:devbox'])
    ])

    act(() => {
      result.current.toggleGroup('cap:evictable')
      result.current.toggleGroup('cap:listed-keep')
    })
    expect(result.current.collapsedGroups.has('cap:evictable')).toBe(false)
    expect(result.current.collapsedGroups.has('cap:listed-keep')).toBe(false)

    const manyListed = Array.from({ length: 515 }, (_, index) =>
      group(`cap:b-${index}`, `Batch ${index}`, [index === 0 ? 'local' : 'ssh:devbox'])
    )
    rerender({
      groups: [group('cap:listed-keep', 'Listed Keep', ['ssh:devbox']), ...manyListed]
    })

    act(() => {
      for (const item of manyListed) {
        result.current.toggleGroup(item.key)
      }
    })

    expect(result.current.collapsedGroups.has('cap:listed-keep')).toBe(false)
    expect(result.current.collapsedGroups.has('cap:b-0')).toBe(false)
    expect(result.current.collapsedGroups.has('cap:b-514')).toBe(false)

    rerender({
      groups: [
        group('cap:evictable', 'Evictable', ['local']),
        group('cap:listed-keep', 'Listed Keep', ['ssh:devbox'])
      ]
    })

    expect(result.current.collapsedGroups.has('cap:listed-keep')).toBe(false)
    expect(result.current.collapsedGroups.has('cap:evictable')).toBe(true)
  })

  it('preserves previously persisted collapsedGroups and expands them on first click across multiple hosts', () => {
    window.localStorage.setItem(
      AI_VAULT_VIEW_OPTIONS_STORAGE_KEY,
      JSON.stringify({ collapsedGroups: ['legacy:a'] })
    )
    const groups = [
      group('legacy:a', 'Repo A', ['local']),
      group('legacy:b', 'Repo B', ['ssh:devbox'])
    ]
    const { result } = renderPanelCollapse(groups)

    expect(result.current.collapsedGroups.has('legacy:a')).toBe(true)
    expect(result.current.collapsedGroups.has('legacy:b')).toBe(true)

    act(() => result.current.toggleGroup('legacy:a'))
    expect(result.current.collapsedGroups.has('legacy:a')).toBe(false)
    expect(result.current.collapsedGroups.has('legacy:b')).toBe(true)
  })
})
