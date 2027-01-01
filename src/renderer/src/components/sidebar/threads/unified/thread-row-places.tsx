import type { ReactNode } from 'react'
import { Folder, Server } from 'lucide-react'
import { RepoMark } from '@/components/repo/RepoMark'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import type { SidebarThread } from '../thread-record'
import { ThreadPlace } from './ThreadRowLines'

/** Where a detailed row says its thread is: its project over the title, its workspace and computer under it. */
export function threadRowPlaces({
  thread: { repo },
  title,
  project: projectLabel,
  workspace,
  elsewhere,
  host,
  namesProject,
  view
}: {
  thread: SidebarThread
  title: string
  project: string | undefined
  workspace: string | undefined
  /** "in …", when its agent runs in another worktree. */
  elsewhere: string | null
  host: string | null
  /** False under a project's heading, which already names it. */
  namesProject: boolean
  view: UnifiedSidebarView
}): { above?: ReactNode; below?: ReactNode } {
  // Outside a project, the workspace stands in for one.
  const project = namesProject && view.projectName ? (projectLabel ?? workspace) : undefined
  // A folder's own workspace goes by the project's name, without what tells it from another project.
  const alreadyNamed = project || !namesProject ? (repo?.displayName ?? project) : undefined
  const named =
    view.workspaceName && workspace !== alreadyNamed && workspace !== title ? workspace : undefined
  const place = [named, host].filter(Boolean).join(' · ')
  return {
    above: project ? (
      <ThreadPlace
        icon={repo ? <RepoMark repo={repo} /> : <Folder className="size-3.5" />}
        name={project}
      />
    ) : undefined,
    below:
      place || elsewhere ? (
        <ThreadPlace
          icon={host ? <Server className="size-3.5" /> : undefined}
          name={place}
          elsewhere={elsewhere}
        />
      ) : undefined
  }
}
