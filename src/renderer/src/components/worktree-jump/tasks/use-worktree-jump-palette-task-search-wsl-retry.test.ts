// @vitest-environment happy-dom
// A stopped WSL distro refuses Cmd-J's task search; only the user's Retry of that source may start it.
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { buildPaletteFilterModel } from '../../cmd-j/palette-filter-options'
import { EMPTY_PALETTE_FILTER } from '../../cmd-j/palette-filter'
import type { createCmdJTaskSearchRequests } from '../../cmd-j/task-search-requests'

type BuildArgs = Parameters<typeof createCmdJTaskSearchRequests>[0]
const builds: { query: string; wake: boolean }[] = []
vi.mock('../../cmd-j/task-search-requests', () => ({
  createCmdJTaskSearchRequests: (args: BuildArgs) => {
    const wake = args.wakeRequestIds?.has('github:local:repo-1') === true
    builds.push({ query: args.query, wake })
    return [
      {
        id: 'github:local:repo-1',
        provider: 'github',
        hostId: 'local',
        hostLabel: 'Local',
        run: async () => {
          throw new Error(
            "Error invoking remote method 'gh:listWorkItems': Error: WSL distro 'Ubuntu' is not running. Retry, or open a terminal in it, to start it."
          )
        }
      }
    ]
  }
}))

import { useWorktreeJumpPaletteTaskSearch } from './use-worktree-jump-palette-task-search'

const filterModel = buildPaletteFilterModel({
  repos: [],
  worktrees: [],
  hostOptions: [],
  projects: [],
  projectHostSetups: []
})

const refusal = "WSL distro 'Ubuntu' is not running. Retry, or open a terminal in it, to start it."

async function renderRefusedSearch() {
  const search = renderHook(
    ({ query, visible }: { query: string; visible: boolean }) =>
      useWorktreeJumpPaletteTaskSearch({
        visible,
        query,
        repos: [],
        settings: null,
        filter: EMPTY_PALETTE_FILTER,
        hostOptions: [],
        filterModel,
        defaultHostId: 'local',
        runtimeStatusByEnvironmentId: new Map()
      }),
    { initialProps: { query: 'bug', visible: true } }
  )
  await waitFor(() => expect(search.result.current.taskSearchWslRefusals).toEqual([refusal]))
  return search
}

it('wakes the refused source on Retry and never on typing', async () => {
  const search = await renderRefusedSearch()

  act(() => search.result.current.retryTaskSearch())
  await waitFor(() => expect(builds.at(-1)).toEqual({ query: 'bug', wake: true }))
  await waitFor(() => expect(search.result.current.taskSearchWslRefusals).toHaveLength(1))

  search.rerender({ query: 'bugs', visible: true })
  await waitFor(() => expect(builds.at(-1)?.query).toBe('bugs'))
  expect(builds.at(-1)).toEqual({ query: 'bugs', wake: false })
})

it('drops the wake of a Retry typed away from before its search ran', async () => {
  const search = await renderRefusedSearch()

  act(() => search.result.current.retryTaskSearch())
  search.rerender({ query: 'bugs', visible: true })
  search.rerender({ query: 'bug', visible: true })
  expect(builds.at(-1)).toEqual({ query: 'bug', wake: false })
})

it('drops the wake of a Retry closed before its search ran', async () => {
  const search = await renderRefusedSearch()

  act(() => search.result.current.retryTaskSearch())
  search.rerender({ query: 'bug', visible: false })
  search.rerender({ query: 'bug', visible: true })
  expect(builds.at(-1)).toEqual({ query: 'bug', wake: false })
})
