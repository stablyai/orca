import { ipcRenderer } from 'electron'
import type { GitLabMergeMRResult, GitLabMRInvolvement } from '../../../shared/gitlab/gitlab-types'
import type { TaskSourceContext } from '../../../shared/work-items/task-source-context'

type GitLabRepoSelectorArgs = {
  repoPath: string
  repoId?: string | null
  sourceContext?: TaskSourceContext | null
}

export const glApi = {
  viewer: () => ipcRenderer.invoke('gitlab:viewer'),
  diagnoseAuth: () => ipcRenderer.invoke('gitlab:diagnoseAuth'),
  rateLimit: (args?: { force?: boolean; host?: string | null }) =>
    ipcRenderer.invoke('gitlab:rateLimit', args),

  projectSlug: (args: GitLabRepoSelectorArgs) => ipcRenderer.invoke('gitlab:projectSlug', args),

  mrForBranch: (
    args: GitLabRepoSelectorArgs & {
      branch: string
      linkedMRIid?: number | null
    }
  ) => ipcRenderer.invoke('gitlab:mrForBranch', args),

  mr: (args: GitLabRepoSelectorArgs & { iid: number }) => ipcRenderer.invoke('gitlab:mr', args),

  listMRs: (
    args: GitLabRepoSelectorArgs & {
      state?: 'opened' | 'merged' | 'closed' | 'all'
      page?: number
      perPage?: number
      query?: string
      involvement?: GitLabMRInvolvement
      wakeWslDistro?: boolean
    }
  ) => ipcRenderer.invoke('gitlab:listMRs', args),

  listWorkItems: (
    args: GitLabRepoSelectorArgs & {
      state?: 'opened' | 'merged' | 'closed' | 'all'
      page?: number
      perPage?: number
      query?: string
      /** A user's Retry: may start the repo's stopped WSL distro (E9). */
      wakeWslDistro?: boolean
    }
  ) => ipcRenderer.invoke('gitlab:listWorkItems', args),

  issue: (args: GitLabRepoSelectorArgs & { number: number }) =>
    ipcRenderer.invoke('gitlab:issue', args),

  listIssues: (
    args: GitLabRepoSelectorArgs & {
      state?: 'opened' | 'closed' | 'all'
      assignee?: string
      limit?: number
      page?: number
      query?: string
      wakeWslDistro?: boolean
    }
  ) => ipcRenderer.invoke('gitlab:listIssues', args),

  createIssue: (
    args: GitLabRepoSelectorArgs & {
      title: string
      body: string
    }
  ): Promise<{ ok: true; number: number; url: string } | { ok: false; error: string }> =>
    ipcRenderer.invoke('gitlab:createIssue', args),

  updateIssue: (
    args: GitLabRepoSelectorArgs & {
      number: number
      updates: unknown
    }
  ): Promise<{ ok: true } | { ok: false; error: string }> =>
    ipcRenderer.invoke('gitlab:updateIssue', args),

  addIssueComment: (args: GitLabRepoSelectorArgs & { number: number; body: string }) =>
    ipcRenderer.invoke('gitlab:addIssueComment', args),

  listLabels: (args: GitLabRepoSelectorArgs & { wakeWslDistro?: boolean }): Promise<string[]> =>
    ipcRenderer.invoke('gitlab:listLabels', args),

  listAssignableUsers: (args: GitLabRepoSelectorArgs & { wakeWslDistro?: boolean }) =>
    ipcRenderer.invoke('gitlab:listAssignableUsers', args),

  todos: (args: GitLabRepoSelectorArgs & { wakeWslDistro?: boolean }) =>
    ipcRenderer.invoke('gitlab:todos', args),

  workItemDetails: (
    args: GitLabRepoSelectorArgs & {
      iid: number
      type: 'issue' | 'mr'
      includeReviewDetails?: boolean
      background?: boolean
      projectRef?: unknown
    }
  ) => ipcRenderer.invoke('gitlab:workItemDetails', args),

  mrFileContents: (
    args: GitLabRepoSelectorArgs & {
      projectRef?: unknown
      path: string
      oldPath?: string
      status: string
      baseSha: string
      headSha: string
      wakeWslDistro?: boolean
    }
  ) => ipcRenderer.invoke('gitlab:mrFileContents', args),

  closeMR: (
    args: GitLabRepoSelectorArgs & {
      iid: number
      projectRef?: unknown
    }
  ): Promise<{ ok: true } | { ok: false; error: string }> =>
    ipcRenderer.invoke('gitlab:closeMR', args),

  reopenMR: (
    args: GitLabRepoSelectorArgs & {
      iid: number
      projectRef?: unknown
    }
  ): Promise<{ ok: true } | { ok: false; error: string }> =>
    ipcRenderer.invoke('gitlab:reopenMR', args),

  mergeMR: (
    args: GitLabRepoSelectorArgs & {
      iid: number
      projectRef?: unknown
      method?: 'merge' | 'squash' | 'rebase'
    }
  ): Promise<GitLabMergeMRResult> => ipcRenderer.invoke('gitlab:mergeMR', args),

  updateMR: (
    args: GitLabRepoSelectorArgs & {
      iid: number
      projectRef?: unknown
      updates: unknown
    }
  ): Promise<{ ok: true } | { ok: false; error: string }> =>
    ipcRenderer.invoke('gitlab:updateMR', args),

  updateMRReviewers: (
    args: GitLabRepoSelectorArgs & {
      iid: number
      reviewerIds: number[]
      projectRef?: unknown
    }
  ) => ipcRenderer.invoke('gitlab:updateMRReviewers', args),

  addMRComment: (args: GitLabRepoSelectorArgs & { iid: number; body: string }) =>
    ipcRenderer.invoke('gitlab:addMRComment', args),

  addMRInlineComment: (
    args: GitLabRepoSelectorArgs & {
      iid: number
      input: unknown
      projectRef?: unknown
    }
  ) => ipcRenderer.invoke('gitlab:addMRInlineComment', args),

  resolveMRDiscussion: (
    args: GitLabRepoSelectorArgs & {
      iid: number
      discussionId: string
      resolved: boolean
      projectRef?: unknown
    }
  ) => ipcRenderer.invoke('gitlab:resolveMRDiscussion', args),

  jobTrace: (
    args: GitLabRepoSelectorArgs & { jobId: number; projectRef?: unknown; logExcerpt?: boolean }
  ) => ipcRenderer.invoke('gitlab:jobTrace', args),

  retryJob: (args: GitLabRepoSelectorArgs & { jobId: number; projectRef?: unknown }) =>
    ipcRenderer.invoke('gitlab:retryJob', args),

  workItemByPath: (
    args: GitLabRepoSelectorArgs & {
      host: string
      path: string
      iid: number
      type: 'issue' | 'mr'
    }
  ) => ipcRenderer.invoke('gitlab:workItemByPath', args)
}
