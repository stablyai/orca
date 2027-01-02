import { useSourceControlScope, useSourceControlScopeOwner } from './worktree-scope'
import React, { useState } from 'react'
import { ChevronDown, SlidersHorizontal, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import type {
  SourceControlActionRecipe,
  SourceControlLaunchActionId
} from '#shared/source-control/ai/recipes/source-control-ai-actions'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { LaunchSource } from '#shared/telemetry/schemas/telemetry-property-schemas'
import type { SourceControlAiWriteTarget } from '#shared/source-control/ai/settings/source-control-ai-recipe-save'
import { useTranslate } from '@/i18n/use-translate'
import { SourceControlAgentActionDialog } from '../ai/SourceControlAgentActionDialog'

type SourceControlFixSplitButtonProps = {
  label: string
  actionId: SourceControlLaunchActionId
  dialogTitle: string
  dialogDescription: string
  launchSource: LaunchSource
  contextUnavailableLabel: string
  primaryTitle: string
  primaryAriaLabel: string
  chevronTitle: string
  chevronAriaLabel: string
  worktreeId: string | null
  groupId: string | null
  connectionId?: string | null
  repoId?: string | null
  launchPlatform?: NodeJS.Platform
  prompt: string | null
  isLaunching: boolean
  disabledReason?: string
  variant: React.ComponentProps<typeof Button>['variant']
  size: React.ComponentProps<typeof Button>['size']
  iconClassName: string
  primaryClassName?: string
  chevronClassName?: string
  savedAgentId?: TuiAgent | null
  savedCommandInputTemplate?: string | null
  savedAgentArgs?: string | null
  onSaveAgentDefault?: (
    target: SourceControlAiWriteTarget,
    actionId: SourceControlLaunchActionId,
    recipe: SourceControlActionRecipe
  ) => void | Promise<void>
  onOpenSettings?: () => void
  onFixWithDefaultAgent: (promptOverride?: string) => Promise<boolean> | boolean
  onPromptDelivered?: () => void
}

export function SourceControlFixSplitButton({
  label,
  actionId,
  dialogTitle,
  dialogDescription,
  launchSource,
  contextUnavailableLabel,
  primaryTitle,
  primaryAriaLabel,
  chevronTitle,
  chevronAriaLabel,
  worktreeId,
  groupId,
  connectionId,
  repoId,
  launchPlatform,
  prompt,
  isLaunching,
  disabledReason,
  variant,
  size,
  iconClassName,
  primaryClassName,
  chevronClassName,
  savedAgentId,
  savedCommandInputTemplate,
  savedAgentArgs,
  onSaveAgentDefault,
  onOpenSettings,
  onFixWithDefaultAgent,
  onPromptDelivered
}: SourceControlFixSplitButtonProps): React.JSX.Element {
  const t = useTranslate()
  const scope = useSourceControlScope()
  const owner = useSourceControlScopeOwner()
  // Captured on open: a review that drops out of the store must not discard the draft.
  const [composerPrompt, setComposerPrompt] = useState<string | null>(null)
  const canLaunch = Boolean(worktreeId && groupId && prompt && !disabledReason)
  const dividerClass = variant === 'default' ? 'border-primary-foreground/20' : 'border-border'

  return (
    <>
      <DropdownMenu>
        <Tooltip>
          {/* Disabled buttons get no pointer events or focus, so the wrapper carries the tooltip. */}
          <TooltipTrigger asChild>
            <div
              className="flex shrink-0 items-stretch rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              tabIndex={disabledReason ? 0 : undefined}
              aria-disabled={disabledReason ? true : undefined}
            >
              <Button
                type="button"
                variant={variant}
                size={size}
                className={cn('rounded-r-none', primaryClassName)}
                disabled={isLaunching || !canLaunch}
                title={primaryTitle}
                aria-label={primaryAriaLabel}
                aria-description={disabledReason}
                onClick={() => void onFixWithDefaultAgent()}
              >
                {isLaunching ? (
                  <LoadingSpinner className={iconClassName} />
                ) : (
                  <Sparkles className={iconClassName} aria-hidden="true" />
                )}
                {label}
              </Button>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant={variant}
                  size={size}
                  className={cn('rounded-l-none border-l', dividerClass, chevronClassName)}
                  disabled={isLaunching || !canLaunch}
                  title={chevronTitle}
                  aria-label={chevronAriaLabel}
                >
                  <ChevronDown className={iconClassName} />
                </Button>
              </DropdownMenuTrigger>
            </div>
          </TooltipTrigger>
          {disabledReason ? (
            <TooltipContent side="top" sideOffset={4}>
              {disabledReason}
            </TooltipContent>
          ) : null}
        </Tooltip>
        <DropdownMenuContent align="end" className="min-w-[210px] p-1">
          {worktreeId && groupId && prompt && !disabledReason ? (
            <DropdownMenuItem
              onSelect={() => setComposerPrompt(prompt)}
              className="gap-2 rounded-[7px] px-2 py-1.5 text-[12px] leading-5 font-medium"
            >
              <SlidersHorizontal className="size-4 text-muted-foreground" />
              {t('auto.components.right.sidebar.SourceControl.f0a2dc9e46', 'Customize launch...')}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem disabled>{contextUnavailableLabel}</DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {worktreeId && groupId && composerPrompt !== null ? (
        <SourceControlAgentActionDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              setComposerPrompt(null)
            }
          }}
          actionId={actionId}
          title={dialogTitle}
          description={dialogDescription}
          baseCommandInput={composerPrompt}
          placementWorkspaceId={scope?.placementWorkspaceId}
          initialCwd={scope ? owner?.worktree.path : undefined}
          worktreeId={worktreeId}
          groupId={groupId}
          connectionId={connectionId}
          repoId={repoId}
          promptDelivery="submit-after-ready"
          launchPlatform={launchPlatform}
          launchSource={launchSource}
          savedAgentId={savedAgentId}
          savedCommandInputTemplate={savedCommandInputTemplate}
          savedAgentArgs={savedAgentArgs}
          onSaveAgentDefault={onSaveAgentDefault}
          onOpenSettings={onOpenSettings}
          onLaunched={onPromptDelivered}
        />
      ) : null}
    </>
  )
}
