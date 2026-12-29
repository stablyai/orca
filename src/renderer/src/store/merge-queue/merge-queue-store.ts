import { create } from 'zustand'
import type { HostedMergeQueueReadResult } from '#shared/source-control/merge-queue/hosted-merge-queue-types'

// Why standalone: polled per-repo GitHub data that nothing else reads, so it stays out of the app store.
type MergeQueueStore = {
  byRepo: Record<string, HostedMergeQueueReadResult>
  openRepoId: string | null
  setResult: (repoId: string, result: HostedMergeQueueReadResult) => void
  setOpen: (repoId: string | null) => void
}

export const useMergeQueueStore = create<MergeQueueStore>((set) => ({
  byRepo: {},
  openRepoId: null,
  setResult: (repoId, result) =>
    set((state) => ({ byRepo: { ...state.byRepo, [repoId]: result } })),
  setOpen: (repoId) => set({ openRepoId: repoId })
}))
