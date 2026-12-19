import type { CurrentActionSelection } from '../../../../../../shared/source-control/ai/recipes/source-control-action-selection'
import React, { useRef } from 'react'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import { currentFocusTarget } from '@/components/languages/focus-return'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import type {
  SourceControlActionRecipe,
  SourceControlLaunchActionId
} from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { RunSourceControlAgentActionStartArgs } from './runSourceControlAgentActionStart'
import type { LaunchSource } from '../../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import type { SourceControlAiWriteTarget } from '../../../../../../shared/source-control/ai/settings/source-control-ai-recipe-save'
import { SourceControlAgentActionDialogForm } from './SourceControlAgentActionDialogForm'
import { useSourceControlAgentActionDialog } from './useSourceControlAgentActionDialog'
import { useTranslate } from '@/i18n/use-translate'
import type { SourceControlActionTemplateVariables } from '../../../../../../shared/source-control/ai/recipes/source-control-ai-action-variables'

export type SourceControlAgentActionDialogProps = {
  open: boolean
  initialRecipe?: SourceControlActionRecipe
  initialSelection?: CurrentActionSelection
  onOpenChange: (open: boolean) => void
  actionId: SourceControlLaunchActionId
  title: string
  description: string
  baseCommandInput: string
  templateVariables?: SourceControlActionTemplateVariables
  savedCommandInputTemplate?: string | null
  savedAgentArgs?: string | null
  worktreeId?: string | null
  groupId?: string | null
  placementWorkspaceId?: string
  initialCwd?: string
  connectionId?: string | null
  repoId?: string | null
  promptDelivery?: 'auto-submit' | 'draft' | 'submit-after-ready'
  launchPlatform?: NodeJS.Platform
  launchSource: LaunchSource
  /** Set only for paused-operation recovery, which must not start over Orca's own running Git work. */
  recoveryContext?: RuntimeGitContext | null
  savedAgentId?: TuiAgent | null
  onSaveAgentDefault?: (
    target: SourceControlAiWriteTarget,
    actionId: SourceControlLaunchActionId,
    recipe: SourceControlActionRecipe
  ) => void | Promise<void>
  onOpenSettings?: () => void
  /** Tab creation precedes prompt delivery: use reversible bookkeeping here; host writes belong in onLaunched. */
  onLaunchAccepted?: () => void
  /** Fires when an accepted launch later failed to deliver its prompt. */
  onLaunchAborted?: () => void
  onLaunched?: RunSourceControlAgentActionStartArgs['onLaunched']
  startLabel?: string
  onStart?: RunSourceControlAgentActionStartArgs['onStart']
}

export function SourceControlAgentActionDialog(
  props: SourceControlAgentActionDialogProps
): React.JSX.Element | null {
  return props.open ? <SourceControlAgentActionEditor {...props} /> : null
}

function SourceControlAgentActionEditor(
  props: SourceControlAgentActionDialogProps
): React.JSX.Element {
  const t = useTranslate()
  const {
    open,
    actionId,
    title,
    description,
    baseCommandInput,
    savedCommandInputTemplate,
    onOpenSettings,
    startLabel = t(
      'auto.components.right.sidebar.SourceControlAgentActionDialog.startAgent',
      'Start agent'
    ),
    onSaveAgentDefault
  } = props
  const {
    handleOpenChange,
    agentScopeNote,
    agentOptions,
    selectedAgent,
    hasEnabledAgents,
    detecting,
    surfaceRows,
    statusCopy,
    agentArgs,
    agentArgsApply,
    recipe,
    commandTemplate,
    saveLaunchRecipe,
    saveTargetValue,
    saveTargets,
    settings,
    repo,
    deliveryPlan,
    canStart,
    isStarting,
    isCreateAccepted,
    onAgentPick,
    onAgentArgsChange,
    onCommandTemplateChange,
    onSaveLaunchRecipeChange,
    onSaveAgentDefaultChange,
    handleStart
  } = useSourceControlAgentActionDialog(props)
  const openerRef = useRef<HTMLElement | null>(null)

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="flex max-h-[min(82vh,42rem)] min-w-0 flex-col overflow-hidden sm:max-w-2xl"
        onOpenAutoFocus={() => {
          // No DialogTrigger, so Radix would return focus nowhere.
          openerRef.current = currentFocusTarget()
        }}
        onCloseAutoFocus={(event) => {
          const opener = openerRef.current
          openerRef.current = null
          // A started agent may already own focus.
          if (
            !event.defaultPrevented &&
            opener?.isConnected &&
            document.activeElement === document.body
          ) {
            event.preventDefault()
            opener.focus({ preventScroll: true })
          }
        }}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle className="text-sm">{title}</DialogTitle>
          <DialogDescription className="text-xs">{description}</DialogDescription>
        </DialogHeader>
        <SourceControlAgentActionDialogForm
          actionId={actionId}
          variablePreviews={{ ...props.templateVariables, basePrompt: baseCommandInput }}
          agentScopeNote={agentScopeNote}
          agentOptions={agentOptions}
          selectedAgent={selectedAgent}
          hasEnabledAgents={hasEnabledAgents}
          detecting={detecting}
          surfaceRows={surfaceRows}
          statusCopy={statusCopy}
          agentArgs={agentArgs}
          agentArgsApply={agentArgsApply}
          recipe={recipe}
          commandTemplate={commandTemplate}
          savedCommandInputTemplate={
            props.initialSelection?.current.commandInputTemplate ??
            props.initialRecipe?.commandInputTemplate ??
            savedCommandInputTemplate
          }
          saveLaunchRecipe={saveLaunchRecipe}
          saveTargetValue={saveTargetValue}
          saveTargets={saveTargets}
          settings={settings}
          repo={repo}
          canSaveAgentDefault={Boolean(onSaveAgentDefault)}
          deliveryPlan={deliveryPlan}
          canStart={canStart}
          isStarting={isStarting}
          isCreateAccepted={isCreateAccepted}
          startLabel={startLabel}
          onAgentPick={onAgentPick}
          onAgentArgsChange={onAgentArgsChange}
          onCommandTemplateChange={onCommandTemplateChange}
          onSaveLaunchRecipeChange={onSaveLaunchRecipeChange}
          onSaveAgentDefaultChange={onSaveAgentDefaultChange}
          onOpenSettings={onOpenSettings}
          onCancel={() => handleOpenChange(false)}
          onStart={() => void handleStart()}
        />
      </DialogContent>
    </Dialog>
  )
}
