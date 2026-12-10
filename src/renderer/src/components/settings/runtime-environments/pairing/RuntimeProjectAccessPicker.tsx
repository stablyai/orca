import { useRef, useState } from 'react'
import RepoBadgeLabel from '@/components/repo/RepoBadgeLabel'
import { useTranslate } from '@/i18n/use-translate'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { RuntimeProjectAccess } from '../../../../../../shared/remote-runtime/pairing/runtime-project-access'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { isRepoHiddenFromProjects } from '../../../../../../shared/project/catalog/hidden-projects'
import { Checkbox } from '../../../ui/checkbox'
import { ToggleGroup, ToggleGroupItem } from '../../../ui/toggle-group'

export type ShareableProject = {
  id: string
  displayName: string
  badgeColor: string
  // SSH projects run on another machine, where this computer's checks don't apply.
  onSsh: boolean
  // Hidden from the sidebar: listed only while selected, so access to it can still be removed.
  hidden: boolean
}

/** This computer's projects, in sidebar order; another runtime's are never this computer's to share. */
export function shareableProjectsOf(repos: readonly Repo[]): ShareableProject[] {
  return repos.flatMap((repo) => {
    const host = getRepoExecutionHostId(repo)
    if (host !== 'local' && !host.startsWith('ssh:')) {
      return []
    }
    const { id, displayName, badgeColor } = repo
    return [
      {
        id,
        displayName,
        badgeColor,
        onSsh: host !== 'local',
        hidden: isRepoHiddenFromProjects(repo)
      }
    ]
  })
}

export function isProjectAccessComplete(access: RuntimeProjectAccess): boolean {
  return access.kind === 'all' || access.repoIds.length > 0
}

type RuntimeProjectAccessPickerProps = {
  idPrefix: string
  projects: readonly ShareableProject[]
  value: RuntimeProjectAccess
  onChange: (access: RuntimeProjectAccess) => void
  disabled?: boolean
}

export function RuntimeProjectAccessPicker({
  idPrefix,
  projects,
  value,
  onChange,
  disabled = false
}: RuntimeProjectAccessPickerProps): React.JSX.Element {
  const t = useTranslate()
  // Switching to full access and back keeps the projects already checked.
  const lastChecked = useRef<string[]>(value.kind === 'projects' ? value.repoIds : [])
  const checked = new Set(value.kind === 'projects' ? value.repoIds : [])
  // Hidden projects selected at open stay listed after unchecking, so the choice can be undone.
  const [initiallyChecked] = useState(() => new Set(checked))
  const visible = projects.filter(
    (project) => !project.hidden || checked.has(project.id) || initiallyChecked.has(project.id)
  )
  const shareableCount = visible.filter((project) => !project.onSsh).length
  const listed = new Set(visible.map((project) => project.id))
  const setChecked = (repoId: string, on: boolean): void => {
    const next = [
      // Shared ids this computer no longer lists stay shared until the host drops them.
      ...[...checked].filter((id) => !listed.has(id)),
      ...visible
        .filter((project) => (project.id === repoId ? on : checked.has(project.id)))
        .map((project) => project.id)
    ]
    lastChecked.current = next
    onChange({ kind: 'projects', repoIds: next })
  }

  return (
    <div className="space-y-2">
      <div id={`${idPrefix}-label`} className="text-sm font-medium">
        {t('auto.components.settings.RuntimeProjectAccessPicker.label', 'What it can reach')}
      </div>
      <ToggleGroup
        type="single"
        variant="segmented"
        size="sm"
        spacing={1}
        className="w-full"
        aria-labelledby={`${idPrefix}-label`}
        value={value.kind}
        disabled={disabled}
        onValueChange={(kind) => {
          if (kind === 'all') {
            onChange({ kind: 'all' })
          } else if (kind === 'projects') {
            onChange({ kind: 'projects', repoIds: lastChecked.current })
          }
        }}
      >
        <ToggleGroupItem value="all" className="flex-1">
          {t('auto.components.settings.RuntimeProjectAccessPicker.fullAccess', 'Full access')}
        </ToggleGroupItem>
        <ToggleGroupItem value="projects" className="flex-1">
          {t(
            'auto.components.settings.RuntimeProjectAccessPicker.selectedProjects',
            'Selected projects'
          )}
        </ToggleGroupItem>
      </ToggleGroup>

      {value.kind === 'all' ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.RuntimeProjectAccessPicker.fullAccessHelp',
            'Every project on this computer, plus terminals, agents, the browser and settings.'
          )}
        </p>
      ) : (
        <>
          {visible.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.settings.RuntimeProjectAccessPicker.noProjects',
                'Add a project to Orca first.'
              )}
            </p>
          ) : (
            <div
              role="group"
              aria-labelledby={`${idPrefix}-label`}
              className="scrollbar-sleek max-h-48 space-y-0.5 overflow-y-auto rounded-md border border-border/60 p-1"
            >
              {visible.map((project) => {
                const id = `${idPrefix}-${project.id}`
                return (
                  <label
                    key={project.id}
                    htmlFor={id}
                    className="flex min-w-0 items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent has-[:disabled]:cursor-not-allowed has-[:disabled]:hover:bg-transparent"
                  >
                    <Checkbox
                      id={id}
                      checked={checked.has(project.id)}
                      disabled={disabled || project.onSsh}
                      onCheckedChange={(state) => setChecked(project.id, state === true)}
                    />
                    <RepoBadgeLabel
                      name={project.displayName}
                      color={project.badgeColor}
                      className={project.onSsh ? 'text-muted-foreground' : undefined}
                    />
                    {project.onSsh ? (
                      <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                        {t(
                          'auto.components.settings.RuntimeProjectAccessPicker.sshProject',
                          'On SSH, can’t be shared'
                        )}
                      </span>
                    ) : project.hidden ? (
                      <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                        {t(
                          'auto.components.settings.RuntimeProjectAccessPicker.hiddenProject',
                          'Hidden from sidebar'
                        )}
                      </span>
                    ) : null}
                  </label>
                )
              })}
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {shareableCount > 0
              ? t(
                  'auto.components.settings.RuntimeProjectAccessPicker.selectedCount',
                  '{{selected}} of {{total}} selected.',
                  {
                    selected: visible.filter((project) => checked.has(project.id)).length,
                    total: shareableCount
                  }
                )
              : null}{' '}
            {t(
              'auto.components.settings.RuntimeProjectAccessPicker.limitsHelp',
              'It can browse, search and edit files in these projects and read their git history. Terminals, agents, the browser, commits and settings stay off, because each of them can reach every project on this computer. Projects you add later aren’t included.'
            )}
          </p>
        </>
      )}
    </div>
  )
}
