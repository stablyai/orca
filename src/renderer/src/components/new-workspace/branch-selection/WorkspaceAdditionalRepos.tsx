import { useMemo, useSyncExternalStore } from 'react'
import { Check, GitFork, Plus, X } from 'lucide-react'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  additionalWorkspaceRepos,
  MAX_ADDITIONAL_WORKSPACE_REPOS
} from '../../../../../shared/project/task-folder/additional-workspace-repos'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getComposerMemberDraft,
  setComposerAdditionalRepos,
  subscribeComposerMemberBaseBranches
} from './composer-member-base-branches-draft'

export function WorkspaceAdditionalRepos({
  projectId,
  repoId,
  executionHostId
}: {
  projectId?: string | null
  repoId: string
  executionHostId?: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const projects = useAppStoreKey('projects')
  const setups = useAppStoreKey('projectHostSetups')
  const repos = useAppStoreKey('repos')
  const setup = setups.find(
    (entry) =>
      entry.repoId === repoId &&
      (!executionHostId || !entry.hostId || entry.hostId === executionHostId)
  )
  const project = projects.find((entry) => entry.id === (projectId ?? setup?.projectId))
  const candidates = useMemo(() => {
    const anchor = repos.find(
      (entry) =>
        entry.id === repoId &&
        (!executionHostId || getRepoExecutionHostId(entry) === executionHostId)
    )
    return project && anchor ? additionalWorkspaceRepos(anchor, project.members, repos) : []
  }, [project, repos, repoId, executionHostId])
  const { additionalRepoIds = [] } = useSyncExternalStore(subscribeComposerMemberBaseBranches, () =>
    getComposerMemberDraft(project?.id)
  )
  if (!project || isWebClientLocation() || (!candidates.length && !additionalRepoIds.length)) {
    return null
  }
  const toggle = (id: string) => {
    setComposerAdditionalRepos(
      project.id,
      additionalRepoIds.includes(id)
        ? additionalRepoIds.filter((entry) => entry !== id)
        : [...additionalRepoIds, id]
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-1">
      {additionalRepoIds.map((id) => {
        const repo = candidates.find((entry) => entry.id === id)
        const name =
          repo?.displayName ??
          t('newWorkspace.additionalRepos.unavailable', 'Unavailable repository')
        return (
          <Button
            key={id}
            type="button"
            size="xs"
            variant="outline"
            title={repo?.path}
            aria-label={t(
              'newWorkspace.additionalRepos.remove',
              'Remove {{name}} from this workspace',
              { name }
            )}
            onClick={() => toggle(id)}
            className="max-w-full"
          >
            <GitFork className="size-3 text-muted-foreground" />
            <span className={repo ? 'truncate' : 'truncate text-destructive'}>{name}</span>
            <X className="size-3 text-muted-foreground" />
          </Button>
        )
      })}
      <Popover>
        <PopoverTrigger asChild>
          <Button type="button" size="xs" variant="ghost" className="text-muted-foreground">
            <Plus className="size-3.5" />
            {t('newWorkspace.additionalRepos.add', 'Add repository')}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          tone="panel"
          className="w-80 max-w-[var(--radix-popover-content-available-width)]"
        >
          <Command>
            <CommandInput
              placeholder={t('newWorkspace.additionalRepos.search', 'Search repositories…')}
            />
            <CommandList className="max-h-56 p-1">
              <CommandEmpty>
                {t('newWorkspace.additionalRepos.empty', 'No matching repositories')}
              </CommandEmpty>
              {candidates.map((repo) => {
                const checked = additionalRepoIds.includes(repo.id)
                return (
                  <CommandItem
                    key={repo.id}
                    value={repo.id}
                    keywords={[repo.displayName, repo.path]}
                    density="picker"
                    disabled={
                      !checked && additionalRepoIds.length >= MAX_ADDITIONAL_WORKSPACE_REPOS
                    }
                    onSelect={() => toggle(repo.id)}
                  >
                    <GitFork className="size-3.5 text-muted-foreground" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-xs font-medium">{repo.displayName}</span>
                      <span className="truncate text-2xs text-muted-foreground" title={repo.path}>
                        {repo.path}
                      </span>
                    </span>
                    {checked && (
                      <Check
                        className="size-3.5"
                        aria-label={t('newWorkspace.additionalRepos.included', 'Included')}
                      />
                    )}
                  </CommandItem>
                )
              })}
            </CommandList>
            <p className="border-t px-3 py-2 text-2xs text-muted-foreground">
              {t(
                'newWorkspace.additionalRepos.scope',
                'Creates a separate checkout for this workspace only.'
              )}
            </p>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  )
}
