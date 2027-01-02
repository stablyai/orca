import { focusManager, QueryClientProvider } from '@tanstack/react-query'
import { createElement, useEffect } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { createOrcaQueryClient } from '../../query/orca-query-client'
import { noteUserOpen } from '../../query/user-open-intent'
import { innerRepoOpenKey } from './mobile-inner-repo-status-query'
import { useMobileFileExplorerDecorations } from './use-mobile-file-explorer-decorations'

const screenFocus = new Set<(focused: boolean) => void>()
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))
vi.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void | (() => void)) =>
    useEffect(() => {
      let stop = effect()
      const onFocus = (focused: boolean) => {
        stop?.()
        stop = focused ? effect() : undefined
      }
      screenFocus.add(onFocus)
      return () => {
        stop?.()
        screenFocus.delete(onFocus)
      }
    }, [effect])
}))
afterEach(() => {
  focusManager.setFocused(undefined)
  vi.useRealTimers()
})

async function openFiles(innerRepoCount: number) {
  vi.useFakeTimers()
  const client = createFakeRpcClient()
  const counts = { renders: 0, innerReads: 0, letterSets: 0 }
  const reads: unknown[] = []
  const host = { hostId: crypto.randomUUID(), client }
  const target = { exec: 'local', worktree: 'repo-1::/w/a' } as const
  const openFolders = Array.from({ length: innerRepoCount }, (_, i) => ({ relativePath: `r${i}` }))
  const project = { firstRepoMoved: false }
  let shownFolders = openFolders
  let letters: unknown
  const Files = () => {
    counts.renders += 1
    const next = useMobileFileExplorerDecorations({
      host,
      target,
      enabled: true,
      directoryCache: {},
      rows: [],
      openFolders: shownFolders
    })
    counts.letterSets += next === letters ? 0 : 1
    letters = next
    return null
  }
  const answers = async () => {
    for (let round = 0; round < 8; round += 1) {
      for (const { method, args, resolve } of client.requests.splice(0)) {
        const isInner = method === 'git.submoduleStatus'
        if (isInner) {
          counts.innerReads += 1
          reads.push(args[1])
        }
        const entries = isInner
          ? [{ path: 'a.ts', status: 'modified', area: 'unstaged' }]
          : openFolders.map(({ relativePath: path }, i) => ({
              path,
              status: 'modified',
              area: 'unstaged',
              submodule: {
                commitChanged: i === 0 && project.firstRepoMoved,
                trackedChanges: true,
                untrackedChanges: false
              }
            }))
        resolve(rpcSuccess('1', { entries, conflictOperation: 'unknown' }))
      }
      await act(async () => void (await vi.advanceTimersByTimeAsync(1)))
    }
  }
  const queries = createOrcaQueryClient()
  const tree = () => createElement(QueryClientProvider, { client: queries }, createElement(Files))
  let screen: ReturnType<typeof create> | undefined
  act(() => {
    screen = create(tree())
  })
  await answers()
  const count = async (run: () => Promise<void>) => {
    await act(async () => void (await vi.advanceTimersByTimeAsync(2_000)))
    Object.assign(counts, { renders: 0, innerReads: 0, letterSets: 0 })
    await run()
    return { ...counts }
  }
  return {
    project,
    reads,
    count,
    answers,
    cover: (covered: boolean) => act(() => screenFocus.forEach((listener) => listener(!covered))),
    showFolders: (shown: boolean) => {
      shownFolders = shown ? openFolders : []
      act(() => screen?.update(tree()))
    },
    coverAndBack: async (times: number) => {
      for (let i = 0; i < times; i += 1) {
        for (const focused of [false, true]) {
          act(() => screenFocus.forEach((listener) => listener(focused)))
          await answers()
        }
      }
    },
    projectGitChanges: async (times: number) => {
      for (let i = 0; i < times; i += 1) {
        for (const stream of client.streams) {
          stream.emit({ type: 'gitStatusChanged', repoId: 'repo-1' })
        }
        await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)))
        await answers()
      }
    },
    close: () => {
      act(() => screen?.unmount())
      queries.clear()
    }
  }
}

it.each([10, 100])(
  'covering Files %i times renders nothing in an ordinary project',
  async (times) => {
    const files = await openFiles(0)
    const { renders } = await files.count(() => files.coverAndBack(times))
    files.close()
    expect(renders).toBe(0)
  }
)

it('keeps every row when Files is covered and the letters are equal', async () => {
  const files = await openFiles(10)
  const { letterSets } = await files.count(() => files.coverAndBack(10))
  files.close()
  expect(letterSets).toBe(0)
})

it.each([10, 100])(
  '%i project Git changes read no inner repo whose row is equal',
  async (times) => {
    const files = await openFiles(10)
    const { innerReads } = await files.count(() => files.projectGitChanges(times))
    files.close()
    expect(innerReads).toBe(0)
  }
)

it('reads only the inner repo whose row changed', async () => {
  const files = await openFiles(10)
  files.project.firstRepoMoved = true
  const { innerReads } = await files.count(() => files.projectGitChanges(1))
  files.close()
  expect(innerReads).toBe(1)
})

it('reads an inner repo again when its folder is closed and opened again', async () => {
  const files = await openFiles(1)
  const { innerReads } = await files.count(async () => {
    files.showFolders(false)
    files.showFolders(true)
    await files.answers()
  })
  files.close()
  expect(innerReads).toBe(1)
})

type Files = Awaited<ReturnType<typeof openFiles>>

it.each([
  ['closing the folders', (files: Files, away: boolean) => files.showFolders(!away)],
  ['covering Files', (files: Files, away: boolean) => files.cover(away)],
  ['leaving the app', (_: Files, away: boolean) => act(() => focusManager.setFocused(!away))]
])('sends no waiting read after %s, and all of them on return', async (_, leave) => {
  const files = await openFiles(10)
  await files.count(async () => {})
  files.cover(true)
  await files.count(async () => {})
  files.cover(false)
  leave(files, true)
  const away = await files.count(files.answers)
  leave(files, false)
  const back = await files.count(files.answers)
  files.close()
  expect([away.innerReads, back.innerReads]).toEqual([2, 10])
})

// Ten rereads at the workspace's own priority held its status up (#69567).
it('asks for background reads, except in a folder just tapped', async () => {
  const files = await openFiles(2)
  files.showFolders(false)
  noteUserOpen(innerRepoOpenKey('repo-1::/w/a', 'r1'))
  files.showFolders(true)
  await files.answers()
  files.close()
  const tier = (path: string, admissionTier: string) =>
    expect.objectContaining({ submodulePath: path, admissionTier })
  expect(files.reads).toEqual([
    tier('r0', 'background'),
    tier('r1', 'background'),
    tier('r0', 'background'),
    tier('r1', 'status')
  ])
})
