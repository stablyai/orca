import React from 'react'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { WorkItemSourceSearch } from './use-work-item-source-search'

export function SmartWorkspaceSourceTabs({
  model,
  onModeChange,
  inputRef,
  tabsListRef,
  labelled = false
}: {
  model: Pick<WorkItemSourceSearch, 'mode' | 'availableModes'>
  onModeChange: (mode: WorkItemSourceSearch['mode']) => void
  inputRef?: React.RefObject<HTMLInputElement | null>
  tabsListRef?: React.RefObject<HTMLDivElement | null>
  /** The start page's search names each source, as quiet filters beside its field. */
  labelled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  // The page names a workspace elsewhere.
  const modes = labelled
    ? model.availableModes.filter(({ id }) => id !== 'text')
    : model.availableModes
  // Why: the wrapper scrolls; TabsList and TabsTrigger own their own spacing and type.
  return (
    <div
      className={cn(
        'flex min-w-0 items-center gap-2 overflow-x-auto overflow-y-hidden',
        labelled ? 'py-1' : 'border-b border-border/40',
        'scrollbar-sleek'
      )}
    >
      <Tabs
        value={model.mode}
        onValueChange={(value) => {
          const mode = model.availableModes.find((item) => item.id === value)?.id
          if (mode) {
            onModeChange(mode)
          }
        }}
        className="min-w-0 flex-1 gap-0"
      >
        <TabsList
          ref={tabsListRef}
          variant="line"
          size="sm"
          aria-label={t(
            'auto.components.task.project.source.combobox.chooseSource',
            'Choose task source'
          )}
          className={cn('justify-start', labelled && 'gap-0.5')}
          onFocusCapture={(event) => {
            const previous = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null
            const list = event.currentTarget
            if (previous && previous !== inputRef?.current && !list.contains(previous)) {
              event.stopPropagation()
              inputRef?.current?.focus({ preventScroll: true })
            }
          }}
        >
          {modes.map(({ id, label, Icon }) =>
            labelled ? (
              <TabsTrigger
                key={id}
                value={id}
                tabIndex={-1}
                data-smart-name-mode={id}
                className="flex-none font-normal after:hidden group-data-[variant=line]/tabs-list:data-[state=active]:bg-foreground/10 dark:group-data-[variant=line]/tabs-list:data-[state=active]:bg-foreground/12"
              >
                {id === 'smart' ? t('startPage.allSources', 'All') : label}
              </TabsTrigger>
            ) : (
              <Tooltip key={id}>
                {/* Why: TabsTrigger outermost so its data-state (active) wins over the tooltip's. */}
                <TabsTrigger
                  asChild
                  value={id}
                  tabIndex={-1}
                  // Why: icon-only tabs; the label lives in the tooltip and the accessible name.
                  aria-label={label}
                  data-smart-name-mode={id}
                  className="flex-none"
                >
                  <TooltipTrigger>
                    <Icon className="size-3.5" />
                  </TooltipTrigger>
                </TabsTrigger>
                {/* Why: the pointer hangs below its hotspot, so a bottom label sits under the cursor. */}
                <TooltipContent side="top" sideOffset={4}>
                  {label}
                </TooltipContent>
              </Tooltip>
            )
          )}
        </TabsList>
      </Tabs>
    </div>
  )
}
