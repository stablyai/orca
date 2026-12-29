import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { AgentLaunchDefaultsFields } from '@/components/agent/AgentLaunchDefaultsFields'
import { sameAgentLaunchPickerModel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import { memo, useCallback, useLayoutEffect, useRef, type ComponentProps } from 'react'
import { pickSourceControlLaunchAgent } from '../../../../../shared/source-control/ai/source-control-launch-agent-selection'
import { AgentLaunchPicker } from '@/components/agent/AgentLaunchPicker'
import {
  sourceControlPickerDraft,
  applySourceControlPickerDraft,
  sameSourceControlSetupSelection
} from '../../../lib/source-control/ai/source-control-agent-launch-picker'
import {
  canonicalSourceControlActionSelection,
  pickSourceControlActionAgent,
  type CurrentActionSelection
} from '../../../../../shared/source-control/ai/recipes/source-control-action-selection'
import { useAgentMenuObservation } from '@/components/agent/launch-menu/use-new-tab-agent-menu-rows'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  sourceControlRepoAgentRows,
  savedSurfaceForPick,
  type SourceControlAgentRows
} from '@/lib/source-control/ai/source-control-agent-picker'
import { buildAgentLaunchRouteInput } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY } from '../../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import type { SourceControlActionRecipe } from '../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { useTranslate } from '@/i18n/use-translate'

/** The shared surface rows configure a recipe here; they never start an agent. */
type PickerProps = {
  agent: TuiAgent | null
  draftScope?: object
  /** Where the recipe's Permissions and Arguments fields render. */
  launchDefaultsContainer?: HTMLElement | null
  surface?: SourceControlActionRecipe['surface']
  repoId?: string
  disabled?: boolean
  selection?: CurrentActionSelection
  onSetupPick?: (
    selection: CurrentActionSelection,
    previous: CurrentActionSelection,
    argumentsAuthored: boolean
  ) => void
  onPick: (agent: TuiAgent | null, choice: Pick<SourceControlActionRecipe, 'surface'>) => void
}

export function SourceControlActionAgentPicker(props: PickerProps) {
  const repo = useAppStoreKey(
    'repos',
    (repos) => repos.find((repo) => repo.id === props.repoId) ?? null
  )
  const rows = props.repoId
    ? sourceControlRepoAgentRows(repo)
    : {
        target: { workspace: { kind: 'git-worktree' as const } },
        detectionTarget: { kind: 'local' as const }
      }
  const observation = useAgentMenuObservation(rows.target, !props.disabled, rows.detectionTarget)
  const canSaveSurface = canSaveSourceControlActionSurface(rows.target, props.agent ?? 'claude')
  return (
    <SourceControlActionAgentPickerView
      {...props}
      observation={observation}
      canSaveSurface={canSaveSurface}
      cli={observation.selectionFor(props.agent, props.surface).cli}
    />
  )
}

export function canSaveSourceControlActionSurface(
  target: SourceControlAgentRows['target'],
  agent: TuiAgent = 'claude'
): boolean {
  const route = buildAgentLaunchRouteInput(useAppStore.getState(), {
    agent,
    workspace:
      typeof target === 'string' ? { kind: 'git-worktree', worktreeId: target } : target.workspace
  })
  return route.hostCapabilities?.includes(AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY) === true
}

export function sourceControlActionAgentPreview(
  observation: ReturnType<typeof useAgentMenuObservation>,
  agent: TuiAgent | null
) {
  return observation.preferencesPending || observation.detection.detectedIds === null
    ? { status: 'pending' as const }
    : {
        status: 'ready' as const,
        agent: pickSourceControlLaunchAgent({
          savedAgent: agent,
          defaultAgent: observation.preferences.defaultTuiAgent,
          disabledAgents: observation.preferences.disabledTuiAgents,
          detectedAgents: observation.detection.detectedIds
        })
      }
}

type ViewProps = PickerProps & {
  observation: ReturnType<typeof useAgentMenuObservation>
  canSaveSurface: boolean
  cli: boolean
}

export function SourceControlActionAgentPickerView(props: ViewProps) {
  const current = useRef(props)
  useLayoutEffect(() => {
    current.current = props
  })
  const onPick = useCallback<NonNullable<ComponentProps<typeof AgentLaunchPicker>['onPick']>>(
    (agent, draft, entry, surface) => {
      const props = current.current
      const selection =
        props.selection ??
        canonicalSourceControlActionSelection({ agentId: props.agent, surface: props.surface })
      const preview = sourceControlActionAgentPreview(props.observation, props.agent)
      const saved =
        props.agent === agent && (surface === undefined || surface === props.surface)
          ? props.surface
          : props.canSaveSurface
            ? savedSurfaceForPick(props.observation.model, agent, surface, entry)
            : undefined
      if (!draft || props.agent !== agent || props.surface !== saved) {
        props.onPick(agent, { surface: saved })
      }
      if (draft && entry) {
        const picked = pickSourceControlActionAgent(
          selection,
          agent,
          preview.status === 'ready' ? preview.agent : null,
          saved
        )
        const next = applySourceControlPickerDraft(picked, entry, draft)
        if (next !== picked) {
          props.onSetupPick?.(next, selection, draft.recipeEdits?.argumentsAuthored === true)
        }
      }
    },
    []
  )
  const onDefault = useCallback(() => current.current.onPick(null, {}), [])
  return (
    <SelectedSourceControlActionAgentPicker {...props} onSelection={onPick} onDefault={onDefault} />
  )
}

const SelectedSourceControlActionAgentPicker = memo(
  function SelectedSourceControlActionAgentPicker({
    observation,
    onSelection,
    onDefault,
    ...props
  }: ViewProps & {
    onSelection: ComponentProps<typeof AgentLaunchPicker>['onPick']
    onDefault: () => void
  }) {
    const t = useTranslate()
    useUiLanguageRevision()
    const selection =
      props.selection ??
      canonicalSourceControlActionSelection({ agentId: props.agent, surface: props.surface })
    const preview = sourceControlActionAgentPreview(observation, props.agent)
    return (
      <AgentLaunchPicker
        draftScope={props.draftScope}
        model={observation.model}
        agent={props.agent}
        cli={props.cli}
        disabled={props.disabled}
        emptyLabel={t('settings.agents.defaultAgentTitle', 'Default agent')}
        draftForEntry={(entry) =>
          sourceControlPickerDraft(
            selection,
            entry,
            (props.agent === entry.agent ? props.surface : undefined) ?? entry.defaultSurface,
            preview.status === 'ready' ? preview.agent : null
          )
        }
        launchDefaults={AgentLaunchDefaultsFields}
        launchDefaultsContainer={props.launchDefaultsContainer}
        onPick={onSelection}
        choices={[
          {
            id: 'default',
            label: t(
              'auto.components.settings.SourceControlAiActionRecipeDefaults.ee0e5c2a48',
              'Use default agent'
            ),
            onSelect: onDefault
          }
        ]}
      />
    )
  },
  (a, b) =>
    a.agent === b.agent &&
    a.surface === b.surface &&
    a.cli === b.cli &&
    a.disabled === b.disabled &&
    a.draftScope === b.draftScope &&
    a.launchDefaultsContainer === b.launchDefaultsContainer &&
    a.canSaveSurface === b.canSaveSurface &&
    ((!a.selection && !b.selection) ||
      (!!a.selection &&
        !!b.selection &&
        sameSourceControlSetupSelection(a.selection, b.selection))) &&
    a.observation.preferencesPending === b.observation.preferencesPending &&
    a.observation.preferences.defaultTuiAgent === b.observation.preferences.defaultTuiAgent &&
    a.observation.preferences.disabledTuiAgents === b.observation.preferences.disabledTuiAgents &&
    sameAgentLaunchPickerModel(a.observation.model, b.observation.model)
)
