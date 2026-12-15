import { useCallback, useEffect } from 'react'
<<<<<<< HEAD
import { useShallow } from 'zustand/react/shallow'
import { TOPO_CLI_SKILL_NAME } from '@/lib/skills/installation/agent-feature-skill-names'
=======
import { useShallow } from '@/store/shallow'
import { ORCA_CLI_SKILL_NAME } from '@/lib/skills/installation/agent-feature-skill-names'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
import { BROWSER_USE_ENABLED_STORAGE_KEY } from '@/lib/browser/browser-use-setup-state'
import {
  GLOBAL_AGENT_SKILL_SOURCE_KINDS,
  useInstalledAgentSkill
} from '@/hooks/skills/discovery/useInstalledAgentSkills'
import { useActiveProjectSkillRuntime } from '@/hooks/skills/runtime/useActiveProjectSkillRuntime'
import { cn } from '@/lib/class-names'
import { useAppStore } from '../../../../store/index'
import '../../../../../../shared/topo-profiles/constants'
import { TOPO_CLOUD_TEAM_POLICY_FLAGS } from '../../../../../../shared/topo-profiles/topo-cloud-team-policy'
import { useTopoTeamFeatureBlocked } from '@/lib/topo-team-policy'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { BROWSER_FAMILY_LABELS } from '../../../../../../shared/browser/browser-family-labels'
import { SettingsRow } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { matchesSettingsSearch } from '../../search/settings-search'
import {
  BROWSER_USE_SETTINGS_TARGET_ID,
  getBrowserUsePaneSearchEntries
} from './browser-use-search'
import { BrowserUseExamples } from './BrowserUseExamples'
import { BrowserUseComputerUseNotice } from './BrowserUseComputerUseNotice'
import { BrowserUseEnableSwitch } from './BrowserUseEnableSwitch'
import { BrowserUseSkillStep } from './BrowserUseSkillStep'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { BrowserUseCookieImportStep } from './BrowserUseCookieImportStep'
import {
  ensureBrowserUseImportProfile,
  selectBrowserUseImportTarget
} from './browser-use-import-target'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

type BrowserUseSetupProps = {
  /** The host the pane's host picker shows; the skill is checked and installed there. */
  hostId: ExecutionHostId
  onConfigureMoreBrowsers?: () => void
  onOpenComputerUse?: () => void
}

export function BrowserUseSetup(props: BrowserUseSetupProps): React.JSX.Element {
  const t = useTranslate()
  const blocked = useTopoTeamFeatureBlocked(TOPO_CLOUD_TEAM_POLICY_FLAGS.browserUse)
  if (blocked) {
    return (
      <div id={BROWSER_USE_SETTINGS_TARGET_ID}>
        <SettingsRow
          label={t('settings.browserUse.teamDisabled', 'Browser Use is turned off by your team.')}
          control={null}
        />
      </div>
    )
  }
  return <BrowserUseSetupContent {...props} />
}

function BrowserUseSetupContent({
  hostId,
  onConfigureMoreBrowsers,
  onOpenComputerUse
}: BrowserUseSetupProps): React.JSX.Element {
  const t = useTranslate()
  const computerUseBlocked = useTopoTeamFeatureBlocked(TOPO_CLOUD_TEAM_POLICY_FLAGS.computerUse)
  const searchQuery = useAppStore((s) => s.settingsSearchQuery)
  const browserSessionProfiles = useAppStore((s) => s.browserSessionProfiles)
  const fetchBrowserSessionProfiles = appStoreActions.fetchBrowserSessionProfiles
  const browserSessionImportState = useAppStore((s) => s.browserSessionImportState)
  const settings = useAppStore((s) => s.settings)
  const updateSettings = appStoreActions.updateSettings

  const hostLabel = useAppStore((s) => selectExecutionHostDisplayLabel(s, hostId))
  const parsedHostId = parseExecutionHostId(hostId)
  const importDestinationRoute =
    parsedHostId?.kind === 'ssh'
      ? ({ kind: 'ssh', sshTargetId: parsedHostId.targetId, hostLabel } as const)
      : parsedHostId?.kind === 'runtime'
        ? ({
            kind: 'remote-runtime',
            hostLabel,
            environmentId: parsedHostId.environmentId
          } as const)
        : ({ kind: 'local' } as const)

  const skillRuntime = useActiveProjectSkillRuntime(hostId)

  const browserUseEnabled = settings?.agentBrowserUseEnabled !== false

  const toggleBrowserUse = (value: boolean): void => {
    void updateSettings({ agentBrowserUseEnabled: value })
    localStorage.setItem(BROWSER_USE_ENABLED_STORAGE_KEY, value ? '1' : '0')
    if (value) {
      useAppStore.getState().recordFeatureInteraction('agent-browser-setup')
    }
  }

  useEffect(() => {
    if (!browserUseEnabled) {
      return
    }
    void fetchBrowserSessionProfiles()
  }, [browserUseEnabled, fetchBrowserSessionProfiles])

  // Why: the import lands where the current workspace's new tabs (and agents' tabs) open.
  const target = useAppStore(useShallow((s) => selectBrowserUseImportTarget(s, hostId)))
  const targetProfile = target.profileId
    ? browserSessionProfiles.find((p) => p.id === target.profileId)
    : undefined
  const cookiesImported = !!targetProfile?.source
  const targetProfileLabel = translateBrowserSessionProfileLabel(target.label, target.profileId)
  // Why the owner, not the id: a managed profile gaining its id mid-import is the same target.
  const importStepKey = `${hostId}|${
    target.managedOwnerKind
      ? `${target.managedOwnerKind}:${target.managedOwnerId}`
      : `profile:${target.profileId}`
  }`
  const prepareImport = useCallback(
    () => ensureBrowserUseImportProfile(useAppStore.getState, useAppStore.subscribe, hostId),
    [hostId]
  )

  const {
    installed: skillDetected,
    loading: skillLoading,
    error: skillError,
    refresh: refreshSkill
  } = useInstalledAgentSkill(TOPO_CLI_SKILL_NAME, {
    enabled: browserUseEnabled,
    runtimeTarget: skillRuntime.discoveryRuntimeTarget,
    discoveryTarget: skillRuntime.discoveryTarget,
    sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS
  })

  const isImporting =
    target.profileId !== null &&
    browserSessionImportState?.profileId === target.profileId &&
    browserSessionImportState.status === 'importing'

  const showSkillStep = matchesSettingsSearch(searchQuery, [getBrowserUsePaneSearchEntries()[0]])
  const showCookieImportStep = matchesSettingsSearch(searchQuery, [
    getBrowserUsePaneSearchEntries()[1]
  ])
  const steps = [skillDetected, cookiesImported]
  const completedCount = steps.filter(Boolean).length
  const skillDisabled = Boolean(skillRuntime.installDisabledReason)

  const sourceLabel = targetProfile?.source
    ? `${BROWSER_FAMILY_LABELS[targetProfile.source.browserFamily] ?? targetProfile.source.browserFamily}${targetProfile.source.profileName ? ` (${targetProfile.source.profileName})` : ''}`
    : null

  if (!browserUseEnabled) {
    return (
      <div
        id={BROWSER_USE_SETTINGS_TARGET_ID}
        className="flex items-center justify-between gap-4 py-3"
      >
        <div className="space-y-0.5">
          <p className="text-sm font-medium">
            {t('auto.components.settings.BrowserUsePane.507fdae102', 'Agent browser use')}
          </p>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.BrowserUsePane.96b91c6349',
              'Let coding agents drive this browser with your logins.'
            )}
          </p>
        </div>
        <BrowserUseEnableSwitch
          enabled={browserUseEnabled}
          onToggle={() => toggleBrowserUse(!browserUseEnabled)}
        />
      </div>
    )
  }

  return (
    <div id={BROWSER_USE_SETTINGS_TARGET_ID} className="space-y-3 py-4">
      <div className="flex items-center justify-between gap-3">
        <div className="space-y-0.5">
          <p className="text-sm font-semibold">
            {t('auto.components.settings.BrowserUsePane.507fdae102', 'Agent browser use')}
          </p>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.BrowserUsePane.finishSteps',
              'Let coding agents drive this browser with your logins. Finish the steps below.'
            )}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
              completedCount === steps.length
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                : 'bg-muted text-muted-foreground'
            }`}
          >
            {completedCount}/{steps.length}
          </span>
          <BrowserUseEnableSwitch
            enabled={browserUseEnabled}
            onToggle={() => toggleBrowserUse(!browserUseEnabled)}
          />
        </div>
      </div>

      {onOpenComputerUse && !computerUseBlocked ? (
        <BrowserUseComputerUseNotice onOpenComputerUse={onOpenComputerUse} />
      ) : null}

      {showSkillStep ? (
        <SearchableSetting
          title={t(
            'auto.components.settings.BrowserUsePane.4451b3c0a6',
            'Install browser use skill'
          )}
          description={t(
            'auto.components.settings.BrowserUsePane.68ea76eb71',
            "Install the Browser Use skill so agents can operate Topo's browser."
          )}
          keywords={getBrowserUsePaneSearchEntries()[0].keywords}
          className={cn(
            'rounded-xl border border-border/60 bg-card/50 p-4',
            skillDisabled && 'opacity-60'
          )}
        >
          <BrowserUseSkillStep
            skillDetected={skillDetected}
            skillLoading={skillLoading}
            skillError={skillRuntime.installDisabledReason ?? skillError}
            disabled={skillDisabled}
            target={skillRuntime.bundledSkillTarget}
            terminalRuntime={skillRuntime.agentRuntime}
            onBeforeInstall={() => {
              useAppStore.getState().recordFeatureInteraction('agent-browser-setup')
            }}
            onRecheck={refreshSkill}
          />
        </SearchableSetting>
      ) : null}

      {showCookieImportStep ? (
        <BrowserUseCookieImportStep
          // Why keyed: a new host or target drops a pending import, so the dialog only opens where the text says.
          key={importStepKey}
          cookiesImported={cookiesImported}
          profileLabel={targetProfileLabel}
          reason={target.reason}
          prepareImport={prepareImport}
          isImporting={isImporting}
          sourceLabel={sourceLabel}
          destinationRoute={importDestinationRoute}
          onConfigureMoreBrowsers={onConfigureMoreBrowsers}
        />
      ) : null}

      <BrowserUseExamples />
    </div>
  )
}
