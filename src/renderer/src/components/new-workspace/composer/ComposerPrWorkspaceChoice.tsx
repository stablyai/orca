import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { branchRefLabel } from '#shared/git/refs/branch-ref-label'
import type { Worktree } from '#shared/worktree/types'

export const NEW_WORKSPACE = 'new'

export type ComposerPrWorkspaceChoiceProps = {
  workspaces: readonly Worktree[]
  /** Undefined creates a new workspace. */
  selected: Worktree | undefined
  onSelect: (choice: string) => void
}

export function ComposerPrWorkspaceChoice({
  workspaces,
  selected,
  onSelect
}: ComposerPrWorkspaceChoiceProps): React.JSX.Element {
  const t = useTranslate()
  const title = t('workspace.prWorkspaceChoice.title', 'Workspace for this pull request')
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="text-xs font-medium text-muted-foreground">{title}</legend>
      <RadioGroup aria-label={title} value={selected?.id ?? NEW_WORKSPACE} onValueChange={onSelect}>
        {[...workspaces, undefined].map((workspace) => (
          <label
            key={workspace?.id ?? NEW_WORKSPACE}
            className={cn(
              'flex min-w-0 cursor-pointer items-start gap-2 rounded-md border border-border p-3 text-xs',
              workspace === selected && 'bg-accent/50 text-accent-foreground'
            )}
          >
            <RadioGroupItem value={workspace?.id ?? NEW_WORKSPACE} className="mt-0.5" />
            {workspace ? (
              <span className="min-w-0 space-y-1">
                <span className="block pb-1 font-medium">
                  {t('workspace.prWorkspaceChoice.existing', 'Existing workspace')}
                </span>
                <span className="block truncate font-medium">{workspace.displayName}</span>
                <span className="block truncate font-mono text-2xs text-muted-foreground">
                  {[branchRefLabel(workspace.branch), workspace.path].filter(Boolean).join(' · ')}
                </span>
              </span>
            ) : (
              <span className="min-w-0 space-y-1">
                <span className="block font-medium">
                  {t('auto.components.sidebar.SidebarHeader.92154beb7e', 'New workspace')}
                </span>
                <span className="block text-muted-foreground">
                  {t(
                    'workspace.prWorkspaceChoice.newHint',
                    'Create another worktree for this pull request.'
                  )}
                </span>
              </span>
            )}
          </label>
        ))}
      </RadioGroup>
    </fieldset>
  )
}
