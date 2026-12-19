import {
  selectSourceControlActionRecipe,
  type CurrentActionSelection
} from '../../../../../../shared/source-control/ai/recipes/source-control-action-selection'
import {
  AgentLaunchChoiceCancelled,
  acquireAgentLaunchChoices
} from '@/lib/agent-session/launch/inventory/host-chat-program-acquisition'
import { agentsOfferedForLaunch } from '@/lib/agent-session/launch/inventory/host-chat-program'
import { ensureAgentLaunchPreferences } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { buildAgentLaunchRouteInput } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { workspaceKindForWorktreeId } from '../../../../../../shared/agent-launch/contracts/workspace-launch-kind'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { ensureDetectedAgentsForWorktree } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import { isTuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { projectSelectedSourceControlActionLaunch } from '../../../../../../shared/source-control/ai/recipes/source-control-action-launch-preferences'
import { sourceControlLaunchAppliesAgentArgs } from './source-control-launch-agent-args-applicability'
import { buildSourceControlAgentDeliveryPlan } from './buildSourceControlAgentDeliveryPlan'
import {
  runSourceControlAgentActionStart,
  type RunSourceControlAgentActionStartArgs
} from './runSourceControlAgentActionStart'
import { runWithFinally } from '@/lib/run-with-finally'
import type { SourceControlActionTemplateVariables } from '../../../../../../shared/source-control/ai/recipes/source-control-ai-action-variables'
import { renderSourceControlActionCommandTemplate } from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'

/** Primary events own saved starts; opening an editor never authorizes execution. */
type SavedStartArgs = Omit<
  RunSourceControlAgentActionStartArgs,
  'selectedAgent' | 'trimmedCommandInput' | 'saveTargetValue' | 'recipe'
> & {
  selection: CurrentActionSelection
  basePrompt: string
  templateVariables?: SourceControlActionTemplateVariables
  connectionId?: string | null
  onFallback: () => void
}

export function useSavedSourceControlActionStart() {
  const inFlight = useRef(false)
  const [isStarting, setIsStarting] = useState(false)
  const start = async (input: SavedStartArgs | (() => SavedStartArgs)): Promise<void> => {
    if (inFlight.current) {
      return
    }
    inFlight.current = true
    setIsStarting(true)
    await runWithFinally(
      async () => {
        let onFallback = (): void => {}
        let signal: AbortSignal | undefined
        try {
          const args = typeof input === 'function' ? input() : input
          signal = args.signal
          onFallback = () => {
            if (!signal?.aborted) {
              args.onFallback()
            }
          }
          signal?.throwIfAborted()
          const store = useAppStore.getState()
          const { worktreeId } = args
          const recipe = structuredClone(selectSourceControlActionRecipe(args.selection))
          const agent = recipe.agentId
          if (!isTuiAgent(agent) || !worktreeId) {
            onFallback()
            return
          }
          const workspace = { worktreeId, kind: workspaceKindForWorktreeId(worktreeId) }
          const [choices, agentLaunchPreferences] = await Promise.all([
            acquireAgentLaunchChoices(
              workspace,
              () => ensureDetectedAgentsForWorktree(store, worktreeId),
              signal
            ),
            ensureAgentLaunchPreferences(store, workspace, signal)
          ])
          signal?.throwIfAborted()
          const settings = useAppStore.getState().settings
          const projection = projectSelectedSourceControlActionLaunch(recipe, agent, {
            renderedPrompt: renderSourceControlActionCommandTemplate(
              recipe.commandInputTemplate ?? '{basePrompt}',
              { ...args.templateVariables, basePrompt: args.basePrompt }
            ),
            settings: settings
          })
          const route = isTuiAgent(agent)
            ? buildAgentLaunchRouteInput(store, {
                agent,
                workspace: {
                  worktreeId: worktreeId ?? undefined,
                  kind: workspaceKindForWorktreeId(worktreeId ?? '')
                }
              })
            : null
          const appliesArgs =
            recipe.surface === 'terminal' ||
            sourceControlLaunchAppliesAgentArgs({
              agent: isTuiAgent(agent) ? agent : null,
              worktreeId,
              repoId: args.repoId,
              preferredSurface: projection.preferredSurface
            })
          const detectedAgents = appliesArgs
            ? [...(choices.detected ?? [])]
            : agentsOfferedForLaunch(
                useAppStore.getState(),
                workspace,
                choices.detected,
                projection.preferredSurface ? agent : undefined
              )
          const plan = buildSourceControlAgentDeliveryPlan({
            agentLaunchPreferences,
            selectedAgent: agent,
            commandInput: projection.commandInput,
            agentArgs: appliesArgs ? projection.agentArgs : undefined,
            detectedAgents,
            connectionUnavailable: args.connectionId === undefined,
            worktreeId,
            launchPlatform: args.launchPlatform
          })
          if (plan.status === 'error') {
            toast.error(plan.error)
            onFallback()
            return
          }
          const launched = await runSourceControlAgentActionStart({
            ...args,
            recipe,
            agentLaunchPreferences,
            selectedAgent: agent,
            trimmedCommandInput: projection.commandInput,
            launchChoice: {
              agent,
              route: appliesArgs ? 'terminal-tui' : 'structured-native-chat',
              requestedSurface: projection.requestedSurface,
              executionHostId: route ? parseExecutionHostId(route.executionHostId)?.id : undefined
            },
            saveTargetValue: 'none'
          })
          if (!launched) {
            onFallback()
          }
        } catch (error) {
          if (
            signal?.aborted ||
            error instanceof AgentLaunchChoiceCancelled ||
            (error instanceof DOMException && error.name === 'AbortError')
          ) {
            return
          }
          console.error('Saved Source Control action failed', error)
          onFallback()
        }
      },
      () => {
        inFlight.current = false
        setIsStarting(false)
      }
    )
  }
  return { start, isStarting }
}
