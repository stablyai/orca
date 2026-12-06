import React from 'react'
import { LoaderCircle, Tag } from 'lucide-react'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  LINEAR_EDIT_MENU_ITEM_WITH_ICON_CLASS,
  LinearEditChipAdornment
} from '@/components/task-page/linear/item-drawer/linear-item-drawer-edit-controls'
import type { LinearIssueEditController } from '@/components/task-page/linear/item-drawer/linear-item-drawer-edit-controller'

export function LinearIssueLabelsProperty({
  controller,
  rowClassName,
  iconClassName,
  t = translate
}: {
  controller: LinearIssueEditController
  rowClassName: string
  iconClassName: string
  t?: Translate
}): React.JSX.Element {
  const {
    labelPopoverOpen,
    setLabelPopoverOpen,
    labelsPending,
    localLabels,
    labels,
    localLabelIds,
    handleLabelToggle,
    checkIcon
  } = controller

  return (
    <section className="space-y-1 border-t border-border/50 pt-3">
      <div className="px-2 pb-1 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
        {t('auto.components.LinearItemDrawer.64bfffc4dd', 'Labels')}
      </div>
      {localLabels.length > 0 ? (
        <div className="flex flex-wrap gap-1 px-2 pb-1">
          {localLabels.map((label) => (
            <span
              key={label}
              className="inline-flex max-w-full items-center truncate rounded border border-border/60 bg-background px-1.5 py-0.5 text-2xs font-medium text-foreground"
            >
              {label}
            </span>
          ))}
        </div>
      ) : null}
      <Popover open={labelPopoverOpen} onOpenChange={setLabelPopoverOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={labelsPending}
            className={rowClassName}
            aria-label={
              localLabels.length
                ? t('auto.components.LinearItemDrawer.7f7b89b631', 'Labels: {{value0}}', {
                    value0: localLabels.join(', ')
                  })
                : t('auto.components.LinearItemDrawer.23886c7eec', 'Add label')
            }
            aria-busy={labelsPending || labels.loading}
          >
            <Tag className={iconClassName} />
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              {localLabels.length
                ? t('auto.components.LinearItemDrawer.editLabels', 'Edit labels')
                : t('auto.components.LinearItemDrawer.23886c7eec', 'Add label')}
            </span>
            <LinearEditChipAdornment loading={labels.loading} pending={labelsPending} />
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-52" align="start">
          <div className="max-h-60 overflow-y-auto scrollbar-sleek p-1">
            {labels.error ? (
              <div className="px-2 py-3 text-center text-xs text-destructive">{labels.error}</div>
            ) : labels.loading ? (
              <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
                <LoaderCircle className="size-3 animate-spin" />
                {t('auto.components.LinearItemDrawer.cddd9b04a7', 'Loading labels')}
              </div>
            ) : labels.data.length > 0 ? (
              labels.data.map((label) => {
                const selected = localLabelIds.includes(label.id)
                const safeColor = /^#[0-9a-fA-F]{3,8}$/.test(label.color.trim())
                  ? label.color.trim()
                  : undefined
                return (
                  <button
                    key={label.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => handleLabelToggle(label.id)}
                    className={LINEAR_EDIT_MENU_ITEM_WITH_ICON_CLASS}
                  >
                    <span
                      className={cn(
                        'flex size-3.5 items-center justify-center rounded-sm border',
                        selected
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-input'
                      )}
                    >
                      {selected && checkIcon}
                    </span>
                    <span
                      className="inline-block size-2 rounded-full bg-muted-foreground"
                      style={safeColor ? { backgroundColor: safeColor } : undefined}
                    />
                    <span className="truncate">{label.name}</span>
                  </button>
                )
              })
            ) : (
              <div className="px-2 py-3 text-center text-xs text-muted-foreground">
                {t('auto.components.LinearItemDrawer.367f828482', 'No labels found')}
              </div>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </section>
  )
}
