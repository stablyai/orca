import type { NativeQuery } from './task-api'
export type Filter = 'open' | 'closed' | 'all'
export type Issue = {
  number: string
  title: string
  state: 'open' | 'closed'
  url: string
}
export type Page = { issues: Issue[]; more: boolean }
export type Project = { id: string; hostId: string; name: string; path: string }
export type Target = {
  repo: string
  number: string
  projectId: string
  hostId: string
}
export type Plan = {
  name: string
  url: string
  project: Project
  status: 'ready' | 'pending' | 'created'
  workspaceId: string
}
export type Reply<T> = { ok: true; value: T } | { ok: false; message: string }

declare module 'orca' {
  type PluginRequests = {
    nativeTasks: { input: NativeQuery; output: Reply<unknown> }
    config: {
      output: Reply<{ repo: string; hasToken: boolean; protected: boolean }>
    }
    configure: { input: { repo: string }; output: Reply<string> }
    issues: {
      input: { repo: string; filter: Filter; page: number }
      output: Reply<Page>
    }
    projects: { output: Reply<{ projects: Project[]; truncated: boolean }> }
    context: {
      output: Reply<{ repo: string; number: string; url: string } | null>
    }
    preview: { input: Target; output: Reply<Plan> }
    recoveryChoices: {
      input: Target
      output: Reply<{ workspaces: { id: string; label: string }[]; truncated: boolean }>
    }
    recover: { input: Target & { workspaceId: string }; output: Reply<Plan> }
    create: { input: Target & { confirmedName: string }; output: Reply<Plan> }
  }
}
