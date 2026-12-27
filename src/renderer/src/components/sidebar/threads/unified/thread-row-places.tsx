import type { ReactNode } from 'react'
import { Folder, Server } from 'lucide-react'
import { RepoMark } from '@/components/repo/RepoMark'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import type { SidebarThread } from '../thread-record'
import { ThreadPlace } from './ThreadRowLines'

/** Where a detailed row says its thread is: its project over the title, its workspace and computer under it. */
export function threadRowPlaces({
  thread: { repo },
  workspace,
  host,
  view
}: {
  thread: SidebarThread
  workspace: string | undefined
  host: string | null
  view: UnifiedSidebarView
}): { above?: ReactNode; below?: ReactNode } {
  // Outside a project, the workspace stands in for one.
  const project = view.projectName ? (repo?.displayName ?? workspace) : undefined
  // A folder's own workspace goes by the project's name.
  const named = view.workspaceName && workspace !== project ? workspace : undefined
  const place = [named, host].filter(Boolean).join(' · ')
  return {
    above: project ? (
      <ThreadPlace
        icon={repo ? <RepoMark repo={repo} /> : <Folder className="size-3.5" />}
        name={project}
      />
    ) : undefined,
    below: place ? (
      <ThreadPlace icon={host ? <Server className="size-3.5" /> : undefined} name={place} />
    ) : undefined
  }
}
