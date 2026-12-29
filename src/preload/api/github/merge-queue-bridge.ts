import { ipcRenderer } from 'electron'
import type {
  HostedMergeQueueJob,
  HostedMergeQueueReadResult
} from '../../../shared/source-control/merge-queue/hosted-merge-queue-types'

type RepoArgs = { repoPath: string; repoId: string }

export type MergeQueueApi = {
  read: (args: RepoArgs) => Promise<HostedMergeQueueReadResult>
  jobs: (args: RepoArgs & { sha: string }) => Promise<HostedMergeQueueJob[]>
  dismiss: (args: RepoArgs & { prNumbers: number[] }) => Promise<void>
}

export const mergeQueueApi: MergeQueueApi = {
  read: (args) => ipcRenderer.invoke('mergeQueue:read', args),
  jobs: (args) => ipcRenderer.invoke('mergeQueue:jobs', args),
  dismiss: (args) => ipcRenderer.invoke('mergeQueue:dismiss', args)
}
