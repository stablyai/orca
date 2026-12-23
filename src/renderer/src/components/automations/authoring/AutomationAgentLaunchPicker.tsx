import { useCallback, useMemo, useState, type ComponentProps } from 'react'
import { AgentLaunchDefaultsFields } from '@/components/agent/AgentLaunchDefaultsFields'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { AgentLaunchPicker } from '@/components/agent/AgentLaunchPicker'
import { useAgentPickerDraftScope } from '@/components/agent/agent-launch-picker-drafts'
import { useAgentLaunchPickerInventory } from '@/components/agent/use-agent-launch-picker-inventory'
import { useAgentMenuObservation } from '@/components/agent/launch-menu/use-new-tab-agent-menu-rows'
import {
  buildAgentLaunchRouteInput,
  selectAgentLaunchRouteView,
  resolveHostCapabilities,
  type ProspectiveWorkspace
} from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import type { AgentCatalogEntry } from '@/lib/agent-catalog/agent-catalog'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { listedAgentIds } from '../../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import { hiddenDuplicateOpenCodeId } from '../../../../../shared/agent-launch/picker/opencode-duplicate-picker'
import { AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY } from '../../../../../shared/automations/automation-runtime-capabilities'
import { automationLegacyArguments } from '../../../../../shared/automations/launch/automation-legacy-arguments'
import type { AutomationAuthorityRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { draftExtraAgentArgsNeedFreshSession } from './automation-draft-model'
import { agentDetectionTargetForHost } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import type { AgentPickerEntry } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { NewTabAgentMenuModel } from '@/components/agent/launch-menu/new-tab-agent-menu-model'
import { useAutomationAgentPickerEntries } from './use-automation-agent-picker-entries'
import { AutomationExtraAgentArgsField } from './AutomationExtraAgentArgsField'
import { AutomationSurfaceField } from './AutomationSurfaceField'
import type { AutomationDraft } from './AutomationEditorDialog'
import {
  pickAutomationLaunch,
  editAutomationLegacyDraft,
  editsSupplementalArguments
} from './automation-launch-draft'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'

function legacyArgumentsDraft(draft: AutomationDraft): AutomationDraft {
  return {
    ...draft,
    extraAgentArgs:
      draft.launchArgumentsInput?.kind === 'legacy'
        ? draft.launchArgumentsInput.value
        : (automationLegacyArguments(draft.agentId, draft) ?? '')
  }
}

export function AutomationAgentLaunchPicker({
  draft,
  workspace,
  authority,
  visibleAgents,
  settings,
  surface,
  chatSupported,
  onDraftChange
}: {
  draft: AutomationDraft
  workspace: ProspectiveWorkspace
  authority?: AutomationAuthorityRef
  visibleAgents: AgentCatalogEntry[]
  settings: GlobalSettings | null
  surface: 'chat' | 'terminal'
  chatSupported: boolean | null
  onDraftChange: (updater: (current: AutomationDraft) => AutomationDraft) => void
}) {
  const t = useTranslate()
  const state = useAppStoreWithHostStatuses(selectAgentLaunchRouteView)
  const [menuOpen, setMenuOpen] = useState(false)
  const [catalogAgent, setCatalogAgent] = useState<AgentPickerEntry['agent']>()
  const route = buildAgentLaunchRouteInput(state, { agent: draft.agentId, workspace })
  const host = parseExecutionHostId(route.executionHostId)
  const detectionTarget = useMemo(
    () => agentDetectionTargetForHost(route.executionHostId, workspace.worktreeId),
    [route.executionHostId, workspace.worktreeId]
  )
  const capabilities =
    authority?.kind === 'desktop'
      ? [AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY]
      : authority?.kind === 'runtime'
        ? resolveHostCapabilities(state, `runtime:${authority.environmentId}`)
        : null
  const modern = capabilities?.includes(AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY) === true
  // Launch setup's Permissions and Arguments fields read the agents while the menu is closed.
  const observation = useAgentMenuObservation({ workspace }, menuOpen || modern, detectionTarget, {
    openCodePreferred: draft.agentId
  })
  const supplemental = editsSupplementalArguments(draft, modern)
  const legacyDraft = supplemental
    ? {
        ...draft,
        extraAgentArgs:
          draft.launchArgumentsInput?.kind === 'supplemental'
            ? draft.launchArgumentsInput.value
            : draft.extraAgentArgs
      }
    : legacyArgumentsDraft(draft)
  const showLegacyArguments =
    surface === 'terminal' &&
    (!modern || Boolean(draft.extraAgentArgs || draft.launchArgumentsInput))
  const model: NewTabAgentMenuModel = useMemo(() => {
    if (observation.model.state === 'loading') {
      return observation.model
    }
    const enabledDetected = listedAgentIds({
      detected: observation.model.detection.detectedIds,
      disabled: settings?.disabledTuiAgents
    })
    const hiddenOpenCode = hiddenDuplicateOpenCodeId(
      enabledDetected,
      observation.openCodeDuplicate,
      draft.agentId ?? settings?.defaultTuiAgent
    )
    const pickerVisibleAgents = hiddenOpenCode
      ? visibleAgents.filter((agent) => agent.id !== hiddenOpenCode || agent.id === draft.agentId)
      : visibleAgents
    const visibleIds = new Set(pickerVisibleAgents.map((agent) => agent.id))
    const observedRows = observation.model.rows.filter((row) => visibleIds.has(row.agent))
    const observedAgents = new Set(observedRows.map((row) => row.agent))
    const unreadyReason =
      observation.model.detection.detectedIds === null
        ? ('check-failed' as const)
        : ('not-installed' as const)
    const unreadyRows = pickerVisibleAgents
      .filter(({ id }) => !observedAgents.has(id))
      .map(({ id }) => ({
        kind: 'chat-unavailable' as const,
        agent: id,
        reason: unreadyReason,
        executionHostId: host?.id
      }))
    return {
      ...observation.model,
      rows: [...observedRows, ...unreadyRows]
    }
  }, [
    observation.model,
    observation.openCodeDuplicate,
    visibleAgents,
    host?.id,
    draft.agentId,
    settings?.disabledTuiAgents,
    settings?.defaultTuiAgent
  ])

  const observed = useAgentLaunchPickerInventory(
    workspace.worktreeId,
    model,
    modern,
    catalogAgent ?? draft.agentId
  )
  const { entries, draftForEntry } = useAutomationAgentPickerEntries(
    observed,
    state,
    draft,
    workspace,
    visibleAgents,
    surface
  )
  const scope = useAgentPickerDraftScope(JSON.stringify([workspace, authority, draft.agentId]))
  const onPick = useCallback<ComponentProps<typeof AgentLaunchPicker>['onPick']>(
    (agentId, accepted, _entry, pickedSurface) =>
      onDraftChange((current) =>
        pickAutomationLaunch(current, agentId, accepted, pickedSurface, modern, surface)
      ),
    [onDraftChange, modern, surface]
  )
  return (
    <>
      <AgentLaunchPicker
        model={model}
        entries={entries}
        agent={draft.agentId}
        draftScope={scope}
        triggerLabel={
          visibleAgents.find((agent) => agent.id === draft.agentId)?.label ?? draft.agentId
        }
        setupDisabled={!modern}
        launchDefaults={modern ? AgentLaunchDefaultsFields : undefined}
        draftForEntry={draftForEntry}
        onOpenChange={setMenuOpen}
        onCatalogOpen={setCatalogAgent}
        onPick={onPick}
      />
      {!modern ? (
        <AutomationSurfaceField
          draft={draft}
          settings={settings}
          supported={capabilities === null ? null : chatSupported}
          onDraftChange={onDraftChange}
        />
      ) : null}
      {showLegacyArguments ? (
        <AutomationExtraAgentArgsField
          draft={legacyDraft}
          onDraftChange={(update) =>
            onDraftChange((current) => {
              const supplemental = editsSupplementalArguments(current, modern)
              const visible = supplemental
                ? {
                    ...current,
                    extraAgentArgs:
                      current.launchArgumentsInput?.kind === 'supplemental'
                        ? current.launchArgumentsInput.value
                        : current.extraAgentArgs
                  }
                : legacyArgumentsDraft(current)
              const next = update(visible)
              if (next.extraAgentArgs === visible.extraAgentArgs) {
                return { ...current, reuseSession: next.reuseSession }
              }
              return {
                ...editAutomationLegacyDraft(current, next.extraAgentArgs, supplemental),
                reuseSession: next.reuseSession
              }
            })
          }
        />
      ) : modern && draftExtraAgentArgsNeedFreshSession({ ...draft, surface }) ? (
        <div className="mt-2 flex items-center justify-between gap-2">
          <p className="text-xs text-destructive">
            {t(
              'auto.components.automations.launchSettings.needsFreshSession',
              'Agent launch settings require a fresh session for every run.'
            )}
          </p>
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="shrink-0"
            onClick={() => onDraftChange((current) => ({ ...current, reuseSession: false }))}
          >
            {t('auto.components.automations.extraAgentArgs.useFreshSessions', 'Use fresh sessions')}
          </Button>
        </div>
      ) : null}
    </>
  )
}
