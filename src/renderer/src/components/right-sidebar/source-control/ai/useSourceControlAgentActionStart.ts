import { useAppStore } from '@/store'
import { projectSelectedSourceControlActionLaunch } from '../../../../../../shared/source-control/ai/recipes/source-control-action-launch-preferences'
import type { SelectedSourceControlActionRecipe } from '../../../../../../shared/source-control/ai/recipes/source-control-action-selection'
import type { AgentLaunchPreferences } from '@/runtime/agent-launch-settings/host-agent-launch-preferences-resource'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import type { LaunchSource } from '../../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import type {
  SourceControlLaunchActionId,
  SourceControlActionRecipe
} from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { SourceControlAiWriteTarget } from '../../../../../../shared/source-control/ai/settings/source-control-ai-recipe-save'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchChoice } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import { buildSourceControlAgentDeliveryPlan } from './buildSourceControlAgentDeliveryPlan'
import type { SourceControlAgentActionDeliveryPlanState } from './SourceControlAgentActionDialogForm'
import {
  runSourceControlAgentActionStart,
  type RunSourceControlAgentActionStartArgs
} from './runSourceControlAgentActionStart'
import { buildSourceControlAgentConnectionErrorPlan } from './source-control-agent-action-dialog-support'
import { runWithFinally } from '@/lib/run-with-finally'

type UseSourceControlAgentActionStartArgs = {
  open: boolean
  connectionId?: string | null
  selectedAgent: TuiAgent | null
  commandInput: string
  trimmedCommandInput: string
  /** False when the launch would be structured native chat, which reads no CLI arguments. */
  agentArgsApply: boolean
  prepareRecipe?: (agent: TuiAgent) => SelectedSourceControlActionRecipe
  recipe: SelectedSourceControlActionRecipe
  saveLaunchRecipe: boolean
  saveTargetValue: string
  actionId: SourceControlLaunchActionId
  repoId?: string | null
  agentLaunchPreferences: AgentLaunchPreferences
  repo: Pick<Repo, 'id' | 'sourceControlAi'> | null
  worktreeId?: string | null
  groupId?: string | null
  placementWorkspaceId?: string
  initialCwd?: string
  promptDelivery: 'auto-submit' | 'draft' | 'submit-after-ready'
  launchPlatform?: NodeJS.Platform
<<<<<<< HEAD
  /** SSH uses plain topo; omit the local Linux topo-ide rename in its preview. */
  isRemote?: boolean
=======
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
  launchSource: LaunchSource
  recoveryContext?: RuntimeGitContext | null
  connectionUnavailable: boolean
  /** The dialog's one host observation; Start is gated on it having settled. */
  detectedAgents: TuiAgent[]
  /** The picker's choice as rendered when Start was pressed, captured before any await. */
  launchChoice?: AgentLaunchChoice
  onStart?: RunSourceControlAgentActionStartArgs['onStart']
  onSaveAgentDefault?: (
    target: SourceControlAiWriteTarget,
    actionId: SourceControlLaunchActionId,
    recipe: SourceControlActionRecipe
  ) => void | Promise<void>
  onLaunchAccepted?: () => void
  onLaunchAborted?: () => void
  onLaunched?: RunSourceControlAgentActionStartArgs['onLaunched']
  onClose: () => void
}

type SourceControlAgentActionStartWithDetectedAgentsArgs = {
  detectedAgents: TuiAgent[]
}

type UseSourceControlAgentActionStartResult = {
  deliveryPlan: SourceControlAgentActionDeliveryPlanState
  resetDeliveryPlan: () => void
  cancelStart: () => void
  isStarting: boolean
  isCreateAccepted: boolean
  handleStart: () => Promise<void>
  startWithDetectedAgents: (
    args: SourceControlAgentActionStartWithDetectedAgentsArgs
  ) => Promise<boolean>
}

export function useSourceControlAgentActionStart({
  open,
  connectionId,
  selectedAgent,
  commandInput,
  trimmedCommandInput,
  agentArgsApply,
  recipe,
  prepareRecipe,
  saveLaunchRecipe,
  saveTargetValue,
  actionId,
  repoId,
  agentLaunchPreferences,
  repo,
  worktreeId,
  groupId,
  placementWorkspaceId,
  initialCwd,
  promptDelivery,
  launchPlatform,
  launchSource,
  recoveryContext,
  connectionUnavailable,
  detectedAgents,
  launchChoice,
  onStart,
  onSaveAgentDefault,
  onLaunchAccepted,
  onLaunchAborted,
  onLaunched,
  onClose
}: UseSourceControlAgentActionStartArgs): UseSourceControlAgentActionStartResult {
  const [deliveryPlan, setDeliveryPlan] = useState<SourceControlAgentActionDeliveryPlanState>({
    status: 'idle'
  })
  const [phase, setPhase] = useState<'idle' | 'preparing' | 'accepted'>('idle')
  const attemptRef = useRef<{
    controller: AbortController
    accepted: boolean
  } | null>(null)
  const resetDeliveryPlan = useCallback(() => setDeliveryPlan({ status: 'idle' }), [])
  const cancelStart = useCallback(() => {
    const attempt = attemptRef.current
    attempt?.controller.abort()
    // Hiding detaches the UI; only settlement releases an issued creation.
    if (!attempt?.accepted) {
      attemptRef.current = null
      setPhase('idle')
    }
  }, [])
  useEffect(() => cancelStart, [open, worktreeId, connectionId, actionId, cancelStart])

  const buildPlan = useCallback(
    (
      currentDetectedAgents: TuiAgent[],
      submitted: SelectedSourceControlActionRecipe
    ): SourceControlAgentActionDeliveryPlanState =>
      buildSourceControlAgentDeliveryPlan({
        agentLaunchPreferences,
        selectedAgent,
        commandInput,
        // Why: the check must judge the arguments the launch will really apply.
        agentArgs:
          agentArgsApply && selectedAgent
            ? projectSelectedSourceControlActionLaunch(submitted, selectedAgent, {
                renderedPrompt: commandInput,
                settings: useAppStore.getState().settings
              }).agentArgs
            : undefined,
        detectedAgents: currentDetectedAgents,
        connectionUnavailable,
        worktreeId,
        repoId,
        launchPlatform
      }),
    [
      agentLaunchPreferences,
      agentArgsApply,
      commandInput,
      connectionUnavailable,
      selectedAgent,
      worktreeId,
      repoId,
      launchPlatform
    ]
  )

  const startWithDetectedAgents = useCallback(
    async ({
      detectedAgents: nextAgents
    }: SourceControlAgentActionStartWithDetectedAgentsArgs): Promise<boolean> => {
      if (!open || !selectedAgent || attemptRef.current) {
        return false
      }
      if (connectionUnavailable) {
        setDeliveryPlan(buildSourceControlAgentConnectionErrorPlan())
        return false
      }
      const attempt = { controller: new AbortController(), accepted: false }
      attemptRef.current = attempt
      setPhase('preparing')
      return runWithFinally(
        async () => {
          const submitted = prepareRecipe ? prepareRecipe(selectedAgent) : recipe
          const nextPlan = buildPlan(nextAgents, submitted)
          if (nextPlan.status === 'error') {
            setDeliveryPlan(nextPlan)
            return false
          }
          setDeliveryPlan(nextPlan)
          return await runSourceControlAgentActionStart({
            selectedAgent,
            trimmedCommandInput,
            launchChoice,
            recipe: submitted,
            saveTargetValue: saveLaunchRecipe ? saveTargetValue : 'none',
            actionId,
            repoId,
            agentLaunchPreferences,
            repo,
            worktreeId,
            groupId,
            placementWorkspaceId,
            initialCwd,
            promptDelivery,
            launchPlatform,
            launchSource,
            recoveryContext,
            signal: attempt.controller.signal,
            onCreateAccepted: () => {
              if (attemptRef.current === attempt) {
                attempt.accepted = true
                setPhase('accepted')
              }
            },
            onStart,
            onSaveAgentDefault,
            onLaunchAccepted,
            onLaunchAborted,
            onLaunched,
            onClose: () => {
              if (attemptRef.current === attempt && !attempt.controller.signal.aborted) {
                resetDeliveryPlan()
                onClose()
              }
            }
          })
        },
        () => {
          if (attemptRef.current === attempt) {
            attemptRef.current = null
            setPhase('idle')
          }
        }
      )
    },
    [
      actionId,
      agentLaunchPreferences,
      buildPlan,
      launchChoice,
      recipe,
      prepareRecipe,
      connectionUnavailable,
      groupId,
      placementWorkspaceId,
      initialCwd,
      launchSource,
      recoveryContext,
      launchPlatform,
      onClose,
      onLaunchAborted,
      onLaunchAccepted,
      onLaunched,
      onSaveAgentDefault,
      onStart,
      open,
      promptDelivery,
      resetDeliveryPlan,
      repo,
      repoId,
      saveLaunchRecipe,
      saveTargetValue,
      selectedAgent,
      trimmedCommandInput,
      worktreeId
    ]
  )

  const handleStart = useCallback(async () => {
    await startWithDetectedAgents({ detectedAgents })
  }, [detectedAgents, startWithDetectedAgents])

  return {
    deliveryPlan,
    resetDeliveryPlan,
    cancelStart,
    isStarting: phase !== 'idle',
    isCreateAccepted: phase === 'accepted',
    handleStart,
    startWithDetectedAgents
  }
}
