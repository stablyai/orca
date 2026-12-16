import { act } from 'react'
import { vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  makeObservation,
  makePR,
  makeWorktree,
  seedStoreForPRs,
  setupIpcHarness,
  type IpcCounts,
  type Observation
} from './revisit-test-harness'

async function settleQueuedPRRefreshInStore(args: {
  candidate?: { cacheKey?: string }
}): Promise<void> {
  const cacheKey = args.candidate?.cacheKey
  if (!cacheKey) {
    return
  }
  await Promise.resolve()
  useAppStore.setState((s) => {
    const existing = s.prCache[cacheKey]
    return existing
      ? { prCache: { ...s.prCache, [cacheKey]: { data: existing.data, fetchedAt: Date.now() } } }
      : s
  })
}

function trackActiveWindowAndDocListeners() {
  let windowFocus = 0
  let docVisibility = 0
  const origAddWin = window.addEventListener.bind(window)
  const origRemoveWin = window.removeEventListener.bind(window)
  const origAddDoc = document.addEventListener.bind(document)
  const origRemoveDoc = document.removeEventListener.bind(document)
  const addWin = vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, opts) => {
    if (type === 'focus') {
      windowFocus += 1
    }
    return origAddWin(type, listener, opts)
  })
  const removeWin = vi
    .spyOn(window, 'removeEventListener')
    .mockImplementation((type, listener, opts) => {
      if (type === 'focus') {
        windowFocus -= 1
      }
      return origRemoveWin(type, listener, opts)
    })
  const addDoc = vi
    .spyOn(document, 'addEventListener')
    .mockImplementation((type, listener, opts) => {
      if (type === 'visibilitychange') {
        docVisibility += 1
      }
      return origAddDoc(type, listener, opts)
    })
  const removeDoc = vi
    .spyOn(document, 'removeEventListener')
    .mockImplementation((type, listener, opts) => {
      if (type === 'visibilitychange') {
        docVisibility -= 1
      }
      return origRemoveDoc(type, listener, opts)
    })
  return {
    getCounts: () => ({ windowFocus, docVisibility }),
    restore: () => {
      addWin.mockRestore()
      removeWin.mockRestore()
      addDoc.mockRestore()
      removeDoc.mockRestore()
    }
  }
}

export type RoundRobinResources = {
  timers: number
  windowFocus: number
  docVisibility: number
  mutated: number
}

export type RoundRobinRunResult = {
  coldCounts: IpcCounts
  totalCounts: IpcCounts
  insideGrace: { card: number; checks: number; comments: number }
  pastGrace: { card: number; checks: number; comments: number }
  skeletons: { checks: number; comments: number; details: number; access: number }
  baselineResources: RoundRobinResources
  peakResources: RoundRobinResources
  unmountResources: RoundRobinResources
}

export async function runRoundRobinWorkspaceSwitchContract(args: {
  workspaces: number
  switches: number
  stepMs: number
  renderProbe: (worktree: Worktree | null, observation: Observation) => void
}): Promise<RoundRobinRunResult> {
  const roundMs = args.workspaces * args.stepMs
  if (roundMs >= 15_000 || roundMs * 2 <= 15_000) {
    throw new Error('one round must land inside the 15s grace and two rounds past it')
  }
  const listeners = trackActiveWindowAndDocListeners()
  try {
    const { counts, getActiveWorkItemMutatedListeners } = setupIpcHarness({
      onEnqueuePRRefresh: settleQueuedPRRefreshInStore
    })
    const worktrees = Array.from({ length: args.workspaces }, (_, idx) =>
      makeWorktree(`wt-rr-${idx + 1}`, `feature-rr-${idx + 1}`, `head-rr-${idx + 1}`)
    )
    const now = Date.now()
    seedStoreForPRs(
      worktrees,
      worktrees.map((_wt, idx) => ({
        branch: `feature-rr-${idx + 1}`,
        pr: makePR(101 + idx),
        fetchedAt: now
      }))
    )
    const obs = makeObservation()
    const readResources = (): RoundRobinResources => ({
      timers: vi.getTimerCount(),
      ...listeners.getCounts(),
      mutated: getActiveWorkItemMutatedListeners()
    })

    let baselineResources: RoundRobinResources = {
      timers: 0,
      windowFocus: 0,
      docVisibility: 0,
      mutated: 0
    }
    for (let idx = 0; idx < worktrees.length; idx += 1) {
      args.renderProbe(worktrees[idx], obs)
      await act(async () => vi.advanceTimersByTimeAsync(args.stepMs))
      if (idx === 0) {
        baselineResources = readResources()
      }
    }
    const coldCounts = { ...counts }
    obs.checksSkeletons = 0
    obs.commentsSkeletons = 0
    obs.detailsSkeletons = 0
    obs.accessSkeletons = 0

    const insideGrace = { card: 0, checks: 0, comments: 0 }
    const pastGrace = { card: 0, checks: 0, comments: 0 }
    const peakResources = { ...baselineResources }

    for (let step = 0; step < args.switches; step += 1) {
      const before = { ...counts }
      args.renderProbe(worktrees[step % args.workspaces], obs)
      await act(async () => vi.advanceTimersByTimeAsync(args.stepMs))
      const bucket = (Math.floor(step / args.workspaces) + 1) % 2 === 1 ? insideGrace : pastGrace
      bucket.card +=
        counts.prForBranch +
        counts.enqueuePRRefresh -
        (before.prForBranch + before.enqueuePRRefresh)
      bucket.checks += counts.prChecks - before.prChecks
      bucket.comments += counts.prComments - before.prComments
      const active = readResources()
      peakResources.timers = Math.max(peakResources.timers, active.timers)
      peakResources.windowFocus = Math.max(peakResources.windowFocus, active.windowFocus)
      peakResources.docVisibility = Math.max(peakResources.docVisibility, active.docVisibility)
      peakResources.mutated = Math.max(peakResources.mutated, active.mutated)
    }

    args.renderProbe(null, obs)
    return {
      coldCounts,
      totalCounts: { ...counts },
      insideGrace,
      pastGrace,
      skeletons: {
        checks: obs.checksSkeletons,
        comments: obs.commentsSkeletons,
        details: obs.detailsSkeletons,
        access: obs.accessSkeletons
      },
      baselineResources,
      peakResources,
      unmountResources: readResources()
    }
  } finally {
    listeners.restore()
  }
}
