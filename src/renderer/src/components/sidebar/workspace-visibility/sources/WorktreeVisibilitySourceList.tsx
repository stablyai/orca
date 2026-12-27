import React, { useMemo } from 'react'
import { Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type {
  CustomWorktreeVisibilitySource,
  WorktreeVisibilityDefaults
} from '../../../../../../shared/repository/repo-types'
import { normalizeCustomWorktreeVisibilitySources } from '../../../../../../shared/worktree/visibility/visibility-sources'
import {
  WorktreeVisibilitySourceAddForm,
  type WorktreeVisibilitySourceAddResult
} from './WorktreeVisibilitySourceAddForm'
import {
  getWorktreeVisibilitySourceLabel,
  getWorktreeVisibilitySourcePath,
  listWorktreeVisibilitySourceRows,
  resolveWorktreeVisibilitySourceVisibility,
  worktreeVisibilitySourceRowKey,
  type WorktreeVisibilitySourceRow
} from './worktree-visibility-source-rows'

type Props = {
  visibilityDefaults: WorktreeVisibilityDefaults
  customSources: readonly CustomWorktreeVisibilitySource[]
  removableSourceIds?: ReadonlySet<string>
  disabled: boolean
  sourceDefaultsDisabled?: boolean
  onAdd: (rootPath: string) => Promise<WorktreeVisibilitySourceAddResult>
  onRemove: (source: CustomWorktreeVisibilitySource) => Promise<void>
  onToggle: (source: WorktreeVisibilitySourceRow, enabled: boolean) => Promise<void>
}

const NO_PROJECT_SOURCE_IDS: ReadonlySet<string> = new Set()

/** Host-wide source defaults, as edited in Settings. */
export default function WorktreeVisibilitySourceList({
  visibilityDefaults,
  customSources: providedCustomSources,
  removableSourceIds,
  disabled,
  sourceDefaultsDisabled = false,
  onAdd,
  onRemove,
  onToggle
}: Props): React.JSX.Element {
  const t = useTranslate()
  const sources = useMemo(
    () =>
      listWorktreeVisibilitySourceRows(
        normalizeCustomWorktreeVisibilitySources(providedCustomSources) ?? []
      ),
    [providedCustomSources]
  )

  return (
    <section className="grid min-w-0 gap-2" aria-labelledby="worktree-sources-heading">
      <div>
        <h3 id="worktree-sources-heading" className="text-sm font-medium">
          {t('auto.components.sidebar.WorktreeVisibilitySourceList.sources', 'Sources')}
        </h3>
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.sidebar.WorktreeVisibilitySourceList.sourcesDescription',
            'Shown sources include current and future worktrees in the sidebar.'
          )}
        </p>
      </div>
      <div className="overflow-hidden rounded-lg border border-border bg-muted/30">
        {sources.map((source, index) => {
          const label = getWorktreeVisibilitySourceLabel(source, t)
          const key = worktreeVisibilitySourceRowKey(source)
          const accessibleLabel = source.kind === 'custom' ? source.source.rootPath : label
          const sourceDisabled = disabled || (source.kind !== 'other' && sourceDefaultsDisabled)
          const visibility = resolveWorktreeVisibilitySourceVisibility(
            undefined,
            source,
            visibilityDefaults,
            NO_PROJECT_SOURCE_IDS
          )
          return (
            <div
              key={key}
              data-source-row={key}
              data-settings-row=""
              className={`grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-2 px-2.5 py-2 ${index > 0 ? 'border-t border-border' : ''}`}
            >
              <span className="min-w-0">
                <span data-source-title="" className="block truncate text-[13px] font-medium">
                  {label}
                </span>
                <span
                  data-source-path=""
                  className={
                    source.kind === 'other'
                      ? 'block wrap-anywhere text-[11px] text-muted-foreground'
                      : 'block truncate font-mono text-[11px] text-muted-foreground'
                  }
                >
                  {getWorktreeVisibilitySourcePath(source, t)}
                </span>
              </span>
              <span className="flex items-center gap-1">
                {source.kind === 'custom' &&
                (!removableSourceIds || removableSourceIds.has(source.source.id)) ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        className="text-muted-foreground hover:text-destructive"
                        disabled={sourceDisabled}
                        aria-label={t(
                          'auto.components.sidebar.WorktreeVisibilitySourceList.remove',
                          'Remove {{value0}}',
                          { value0: accessibleLabel }
                        )}
                        onClick={() => void onRemove(source.source)}
                      >
                        <Trash2 />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top" sideOffset={4}>
                      {t(
                        'auto.components.sidebar.WorktreeVisibilitySourceList.removeLocation',
                        'Remove custom location'
                      )}
                    </TooltipContent>
                  </Tooltip>
                ) : null}
                <Switch
                  checked={visibility === 'show'}
                  disabled={sourceDisabled}
                  aria-label={accessibleLabel}
                  onCheckedChange={(enabled) => void onToggle(source, enabled)}
                />
              </span>
            </div>
          )
        })}
        <WorktreeVisibilitySourceAddForm
          disabled={disabled || sourceDefaultsDisabled}
          onAdd={onAdd}
          compact
        />
      </div>
    </section>
  )
}
