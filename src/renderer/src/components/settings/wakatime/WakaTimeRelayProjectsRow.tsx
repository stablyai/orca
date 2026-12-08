import { useMemo, useState } from 'react'
import { Plus, Star, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store/index'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

type WakaTimeRelayProjectsRowProps = {
  target: RuntimeClientTarget
  selectedProjects: readonly string[]
  primaryProjects: readonly string[]
  onUpdate: (patch: { relayProjects?: string[]; relayPrimaryProjects?: string[] }) => void
}

function matchesTargetHost(
  executionHostId: string | null | undefined,
  target: RuntimeClientTarget
): boolean {
  if (target.kind === 'local') {
    if (!executionHostId || executionHostId === 'local') {
      return true
    }
    const parsed = parseExecutionHostId(executionHostId)
    return parsed === null || parsed.kind === 'local'
  }
  if (!executionHostId) {
    return false
  }
  const parsed = parseExecutionHostId(executionHostId)
  return parsed?.kind === 'runtime' && parsed.environmentId === target.environmentId
}

export function WakaTimeRelayProjectsRow({
  target,
  selectedProjects,
  primaryProjects,
  onUpdate
}: WakaTimeRelayProjectsRowProps): React.JSX.Element {
  const t = useTranslate()
  const repos = useAppStore((s) => s.repos)
  const folderWorkspaces = useAppStore(selectFolderWorkspaces)
  const projectGroups = useAppStore((s) => s.projectGroups)
  const projects = useAppStore((s) => s.projects)
  const [customDraft, setCustomDraft] = useState('')

  const availableProjects = useMemo(() => {
    const seen = new Map<string, string>()
    const addCandidate = (raw: string | null | undefined): void => {
      const trimmed = raw?.trim()
      if (!trimmed) {
        return
      }
      const key = trimmed.toLowerCase()
      if (!seen.has(key)) {
        seen.set(key, trimmed)
      }
    }

    for (const group of projectGroups) {
      if (matchesTargetHost(group.executionHostId, target)) {
        addCandidate(group.name)
      }
    }
    for (const folder of folderWorkspaces) {
      if (matchesTargetHost(folder.executionHostId, target)) {
        const owningProject = folder.projectId
          ? projects?.find((item) => item.id === folder.projectId)
          : undefined
        addCandidate(owningProject?.displayName || folder.name)
      }
    }
    for (const repo of repos) {
      if (matchesTargetHost(repo.executionHostId, target)) {
        addCandidate(repo.displayName)
      }
    }

    return [...seen.values()].sort((a, b) => a.localeCompare(b))
  }, [projectGroups, folderWorkspaces, projects, repos, target])

  const selectedLower = useMemo(
    () => new Set(selectedProjects.map((name) => name.toLowerCase())),
    [selectedProjects]
  )

  const primaryLower = useMemo(
    () => new Set(primaryProjects.map((name) => name.toLowerCase())),
    [primaryProjects]
  )

  const unselectedAvailable = useMemo(
    () => availableProjects.filter((name) => !selectedLower.has(name.toLowerCase())),
    [availableProjects, selectedLower]
  )

  const addProject = (rawName: string): void => {
    const trimmed = rawName.trim()
    if (!trimmed) {
      return
    }
    if (selectedLower.has(trimmed.toLowerCase())) {
      return
    }
    onUpdate({ relayProjects: [...selectedProjects, trimmed] })
  }

  const removeProject = (name: string): void => {
    const needle = name.toLowerCase()
    const nextProjects = selectedProjects.filter((item) => item.toLowerCase() !== needle)
    if (primaryLower.has(needle)) {
      onUpdate({
        relayProjects: nextProjects,
        relayPrimaryProjects: primaryProjects.filter((item) => item.toLowerCase() !== needle)
      })
      return
    }
    onUpdate({ relayProjects: nextProjects })
  }

  const togglePrimary = (name: string): void => {
    const needle = name.toLowerCase()
    onUpdate({
      relayPrimaryProjects: primaryLower.has(needle)
        ? primaryProjects.filter((item) => item.toLowerCase() !== needle)
        : [...primaryProjects, name]
    })
  }

  const handleAddCustom = (): void => {
    const trimmed = customDraft.trim()
    if (!trimmed) {
      return
    }
    addProject(trimmed)
    setCustomDraft('')
  }

  return (
    <div data-settings-row="" className="space-y-3 py-3">
      <div className="space-y-0.5">
        <div className="text-sm font-medium text-foreground">
          {t('wakatime.settings.relayProjectsTitle', 'Projects to relay')}
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            'wakatime.settings.relayProjectsDesc',
            'Relay mode logs hours only to these projects from the moment Orca opens. When multiple are selected, it rotates naturally across them in realistic bursts.'
          )}
        </p>
      </div>

      {selectedProjects.length > 0 ? (
        <div className="space-y-1.5">
          <div className="flex flex-wrap gap-1.5">
            {selectedProjects.map((name) => {
              const isPrimary = primaryLower.has(name.toLowerCase())
              return (
                <span
                  key={name}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium text-foreground transition-colors',
                    isPrimary ? 'border-foreground/30 bg-accent' : 'border-border bg-accent/60'
                  )}
                >
                  <button
                    type="button"
                    onClick={() => togglePrimary(name)}
                    title={
                      isPrimary
                        ? t(
                            'wakatime.settings.relayProjectPrimaryTooltip',
                            'Primary project (higher weight) — click to unmark'
                          )
                        : t(
                            'wakatime.settings.relayProjectMarkPrimaryTooltip',
                            'Mark as primary project (higher weight)'
                          )
                    }
                    aria-label={
                      isPrimary
                        ? t(
                            'wakatime.settings.relayProjectUnmarkPrimary',
                            'Unmark {{name}} as primary',
                            {
                              name
                            }
                          )
                        : t(
                            'wakatime.settings.relayProjectMarkPrimary',
                            'Mark {{name}} as primary',
                            {
                              name
                            }
                          )
                    }
                    aria-pressed={isPrimary}
                    className={cn(
                      'rounded-sm p-0.5 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                      isPrimary
                        ? 'text-foreground'
                        : 'text-muted-foreground/60 hover:text-foreground'
                    )}
                  >
                    <Star className={cn('size-3 shrink-0', isPrimary ? 'fill-current' : '')} />
                  </button>
                  <span className="max-w-[220px] truncate">{name}</span>
                  <button
                    type="button"
                    onClick={() => removeProject(name)}
                    aria-label={t('wakatime.settings.relayProjectRemove', 'Remove {{name}}', {
                      name
                    })}
                    className="ml-0.5 rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              )
            })}
          </div>
          {selectedProjects.length > 1 ? (
            <p className="text-2xs text-muted-foreground">
              {t(
                'wakatime.settings.relayProjectsPrimaryHint',
                'Click the star on any project to mark it as primary so it receives more weight in rotation.'
              )}
            </p>
          ) : null}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {t(
            'wakatime.settings.relayProjectsEmpty',
            'No projects selected yet. Pick one below or add a custom project name.'
          )}
        </p>
      )}

      {unselectedAvailable.length > 0 ? (
        <div className="space-y-1.5">
          <div className="text-2xs font-medium text-muted-foreground">
            {t('wakatime.settings.relayProjectsAvailable', 'Available in Orca')}
          </div>
          <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto scrollbar-sleek">
            {unselectedAvailable.map((name) => (
              <button
                key={name}
                type="button"
                onClick={() => addProject(name)}
                className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/60 px-2 py-1 text-xs text-muted-foreground transition-colors hover:border-border hover:bg-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <Plus className="size-3 shrink-0" />
                <span className="max-w-[220px] truncate">{name}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="flex items-center gap-2">
        <Input
          type="text"
          variant="code"
          value={customDraft}
          onChange={(event) => setCustomDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              handleAddCustom()
            }
          }}
          placeholder={t(
            'wakatime.settings.relayProjectCustomPlaceholder',
            'Add custom project name (e.g. bidchex-repos)…'
          )}
          className="h-8 max-w-xs"
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={!customDraft.trim()}
          onClick={handleAddCustom}
        >
          <Plus className="size-3.5" />
          {t('wakatime.settings.relayProjectAdd', 'Add')}
        </Button>
      </div>
    </div>
  )
}
