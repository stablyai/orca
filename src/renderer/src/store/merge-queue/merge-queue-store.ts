import { create } from 'zustand'
import type { HostedMergeQueueReadResult } from '#shared/source-control/merge-queue/hosted-merge-queue-types'

// Why standalone: polled per-repo GitHub data that nothing else reads, so it stays out of the app store.
type MergeQueueStore = {
  byRepo: Record<string, HostedMergeQueueReadResult>
  openRepoId: string | null
  setResult: (repoId: string, result: HostedMergeQueueReadResult) => void
  setOpen: (repoId: string | null) => void
  dropDepartures: (repoId: string, prNumbers: number[]) => void
}

export const useMergeQueueStore = create<MergeQueueStore>((set) => ({
  byRepo: {},
  openRepoId: null,
  setResult: (repoId, result) =>
    set((state) => ({ byRepo: { ...state.byRepo, [repoId]: result } })),
  setOpen: (repoId) => set({ openRepoId: repoId }),
  dropDepartures: (repoId, prNumbers) =>
    set((state) => {
      const result = state.byRepo[repoId]
      if (result?.status !== 'ok') {
        return state
      }
      const dropped = new Set(prNumbers)
      const departures = result.snapshot.departures.filter(
        (departure) => !dropped.has(departure.prNumber)
      )
      return {
        byRepo: {
          ...state.byRepo,
          [repoId]: { ...result, snapshot: { ...result.snapshot, departures } }
        }
      }
    })
}))
