import { useMemo, useState } from 'react'
import { Check, Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

type WakaTimeRelayProjectsRowProps = {
  target: RuntimeClientTarget
  selectedProjects: readonly string[]
  onChange: (next: string[]) => void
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
  onChange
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
    onChange([...selectedProjects, trimmed])
  }

  const removeProject = (name: string): void => {
    const needle = name.toLowerCase()
    onChange(selectedProjects.filter((item) => item.toLowerCase() !== needle))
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
        <div className="flex flex-wrap gap-1.5">
          {selectedProjects.map((name) => (
            <span
              key={name}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-accent/60 px-2 py-1 text-xs font-medium text-foreground"
            >
              <Check className="size-3 shrink-0 text-foreground" />
              <span className="max-w-[220px] truncate">{name}</span>
              <button
                type="button"
                onClick={() => removeProject(name)}
                aria-label={t('wakatime.settings.relayProjectRemove', 'Remove {{name}}', { name })}
                className="ml-0.5 rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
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
