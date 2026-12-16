import { useId, type ReactNode } from 'react'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { ComposerExistingPr } from './use-composer-existing-pr'

function WorkspaceDetails({ workspace, id }: { workspace: Worktree; id?: string }) {
  const detail = `${workspace.branch.replace(/^refs\/heads\//, '')} · ${workspace.path}`
  return (
    <span id={id} className="block min-w-0 space-y-1">
      <span className="block truncate text-xs font-medium">{workspace.displayName}</span>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            className="block truncate rounded-sm font-mono text-2xs text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {detail}
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4} className="max-w-sm break-all">
          {detail}
        </TooltipContent>
      </Tooltip>
    </span>
  )
}

export function ComposerExistingPrChoice({
  choice,
  children
}: {
  choice: ComposerExistingPr
  children: ReactNode
}) {
  const t = useTranslate()
  const id = useId()
  if (!choice.visible) {
    return null
  }
  const single = choice.candidates.length === 1 ? choice.selected : undefined
  const selectExisting = () =>
    choice.select(
      choice.selected?.id ?? (choice.candidates.length === 1 ? choice.candidates[0].id : '')
    )
  return (
    <fieldset className="min-w-0 space-y-2" data-existing-pr-workspace>
      <legend className="text-xs font-medium text-muted-foreground">
        {t('workspace.existingPr.title', 'Workspace for this pull request')}
      </legend>
      {choice.candidates.length === 0 ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t(
            'workspace.existingPr.unavailable',
            'This workspace is no longer available. Choose another workspace or create a new one.'
          )}
        </p>
      ) : null}
      <RadioGroup
        aria-label={t('workspace.existingPr.title', 'Workspace for this pull request')}
        value={choice.opening ? 'existing' : 'new'}
        onValueChange={(value) => (value === 'existing' ? selectExisting() : choice.select('new'))}
      >
        <div
          className={cn(
            'min-w-0 rounded-md border border-border',
            choice.opening && 'bg-accent/50 text-accent-foreground'
          )}
        >
          <label className="flex cursor-pointer items-start gap-2 p-3">
            <RadioGroupItem
              value="existing"
              className="mt-0.5"
              aria-labelledby={`${id}-existing`}
              aria-describedby={single ? `${id}-details` : undefined}
            />
            <span className="min-w-0 flex-1 space-y-2">
              <span id={`${id}-existing`} className="block text-xs font-medium">
                {t('workspace.existingPr.existing', 'Existing workspace')}
              </span>
              {single ? <WorkspaceDetails workspace={single} id={`${id}-details`} /> : null}
            </span>
          </label>
          {!single ? (
            <div
              className="space-y-2 px-3 pb-3 pl-9"
              onKeyDown={(event) => event.stopPropagation()}
            >
              <Select
                value={choice.selected?.id ?? ''}
                onValueChange={choice.select}
                disabled={!choice.opening || choice.candidates.length === 0}
              >
                <SelectTrigger
                  className="w-full"
                  aria-label={t('workspace.existingPr.choose', 'Choose existing workspace')}
                >
                  <SelectValue
                    placeholder={t('workspace.existingPr.choose', 'Choose existing workspace')}
                  >
                    {choice.selected?.displayName}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {choice.candidates.map((workspace) => (
                    <SelectItem
                      key={workspace.id}
                      value={workspace.id}
                      textValue={workspace.displayName}
                    >
                      <span className="min-w-0">
                        <span className="block truncate">{workspace.displayName}</span>
                        <span className="block break-all font-mono text-2xs text-muted-foreground">
                          {workspace.branch.replace(/^refs\/heads\//, '')} · {workspace.path}
                        </span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {choice.selected ? <WorkspaceDetails workspace={choice.selected} /> : null}
            </div>
          ) : null}
        </div>
        <div
          className={cn(
            'min-w-0 rounded-md border border-border',
            !choice.opening && 'bg-accent/50 text-accent-foreground'
          )}
        >
          <label className="flex cursor-pointer items-start gap-2 p-3">
            <RadioGroupItem
              value="new"
              className="mt-0.5"
              aria-labelledby={`${id}-new`}
              aria-describedby={`${id}-new-description`}
            />
            <span className="min-w-0 space-y-1">
              <span id={`${id}-new`} className="block text-xs font-medium">
                {t('workspace.existingPr.new', 'New workspace')}
              </span>
              <span id={`${id}-new-description`} className="block text-xs text-muted-foreground">
                {t(
                  'workspace.existingPr.newHint',
                  'Create another worktree for this pull request.'
                )}
              </span>
            </span>
          </label>
          <div
            hidden={choice.opening}
            inert={choice.opening}
            data-existing-pr-new-settings
            onKeyDown={(event) => event.stopPropagation()}
          >
            <div className="mx-3 mb-3 ml-9 space-y-4 border-t border-border pt-3">{children}</div>
          </div>
        </div>
      </RadioGroup>
    </fieldset>
  )
}
