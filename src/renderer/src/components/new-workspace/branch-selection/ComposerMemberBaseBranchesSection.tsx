import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, GitBranch } from 'lucide-react'
import type { ProjectMember } from '../../../../../shared/project/project-types'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { Input } from '@/components/ui/input'
import {
  getComposerMemberBaseBranches,
  setComposerMemberBaseBranch
} from './composer-member-base-branches-draft'

type ComposerMemberBaseBranchesSectionProps = {
  projectId: string | null | undefined
  repoId: string
}

function defaultPlaceholderForMember(member: ProjectMember): string {
  if (member.defaultBaseBranch) {
    return member.defaultRemote && !member.defaultBaseBranch.includes('/')
      ? `${member.defaultRemote}/${member.defaultBaseBranch}`
      : member.defaultBaseBranch
  }
  return member.defaultRemote ? `${member.defaultRemote}/HEAD` : 'Default'
}

export function ComposerMemberBaseBranchesSection({
  projectId,
  repoId
}: ComposerMemberBaseBranchesSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const projects = useAppStore((state) => state.projects)
  const setups = useAppStore((state) => state.projectHostSetups)
  const repos = useAppStore((state) => state.repos)

  const resolvedProject = useMemo(() => {
    if (projectId) {
      return projects.find((entry) => entry.id === projectId) ?? null
    }
    const setup = setups.find((entry) => entry.repoId === repoId)
    return setup ? (projects.find((entry) => entry.id === setup.projectId) ?? null) : null
  }, [projectId, repoId, projects, setups])

  const anchorRepo = useMemo(() => repos.find((entry) => entry.id === repoId), [repos, repoId])

  const gitMembers = useMemo(() => {
    if (!resolvedProject?.members) {
      return []
    }
    const folderAnchor = anchorRepo ? isFolderRepo(anchorRepo) : false
    if (!folderAnchor && resolvedProject.members.length <= 1) {
      return []
    }
    return resolvedProject.members.filter((member) => member.kind === 'git')
  }, [resolvedProject, anchorRepo])

  const activeProjectId = resolvedProject?.id ?? null
  const [expanded, setExpanded] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, string>>(
    () => getComposerMemberBaseBranches(activeProjectId) ?? {}
  )

  if (!activeProjectId || gitMembers.length === 0) {
    return null
  }

  const overrideCount = gitMembers.filter((member) => Boolean(drafts[member.id]?.trim())).length

  return (
    <div className="rounded-lg border border-border/70 bg-muted/20 px-2.5 py-1.5">
      <button
        type="button"
        onClick={() => setExpanded((current) => !current)}
        className="flex w-full items-center justify-between gap-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        <span className="flex items-center gap-1.5 font-medium">
          {expanded ? (
            <ChevronDown className="size-3.5 shrink-0" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0" />
          )}
          <GitBranch className="size-3 shrink-0 opacity-75" />
          <span>
            {t('newWorkspace.memberBaseBranches.title', 'Member base branches ({{count}})', {
              count: gitMembers.length
            })}
          </span>
        </span>
        {overrideCount > 0 ? (
          <span className="text-2xs font-medium text-primary">
            {t('newWorkspace.memberBaseBranches.overrideCount', '{{count}} overridden', {
              count: overrideCount
            })}
          </span>
        ) : (
          <span className="text-2xs text-muted-foreground/80">
            {t('newWorkspace.memberBaseBranches.usingDefaults', 'Project defaults')}
          </span>
        )}
      </button>

      {expanded ? (
        <div className="mt-2 space-y-1.5 border-t border-border/60 pt-2">
          {gitMembers.map((member) => (
            <div key={member.id} className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate text-xs font-medium text-foreground">
                {member.displayName}
              </span>
              <Input
                value={drafts[member.id] ?? ''}
                onChange={(event) => {
                  const value = event.target.value
                  setDrafts((prev) => ({ ...prev, [member.id]: value }))
                  setComposerMemberBaseBranch(activeProjectId, member.id, value)
                }}
                placeholder={defaultPlaceholderForMember(member)}
                className="h-6 w-40 shrink-0 px-2 font-mono text-2xs"
                aria-label={t(
                  'newWorkspace.memberBaseBranches.memberInputAria',
                  'Base branch for {{name}}',
                  { name: member.displayName }
                )}
              />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}
