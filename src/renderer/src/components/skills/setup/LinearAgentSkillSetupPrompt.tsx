import { Suspense, useCallback, useMemo, useState } from 'react'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'
import {
  GLOBAL_AGENT_SKILL_SOURCE_KINDS,
  useInstalledAgentSkillNames
} from '@/hooks/skills/discovery/useInstalledAgentSkills'
import { LINEAR_AGENT_SKILL_NAMES } from '@/lib/skills/installation/agent-feature-skill-names'
import { getLinearAgentSkillUpdateTarget } from '@/hooks/skills/installation/linear-agent-skill-update-target'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import {
  getLinearAgentSkillSetupSuccessDescription,
  getLinearAgentSkillSetupToastDescription,
  getLinearAgentSkillSetupToastTitle
} from './linear-agent-skill-setup-copy'
import {
  dismissLinearAgentSkillSetupReminderToast,
  resetLinearAgentSkillSetupReminderToastForRuntime,
  snoozeLinearAgentSkillSetupReminderToast,
  useLinearAgentSkillSetupReminderToast
} from './linear-agent-skill-setup-reminder-toast'
import {
  getCurrentPlatform,
  getLinearPromptAgentRuntime,
  getLinearPromptSetupCheckIdentity,
  getLinearPromptSkillDiscoveryTarget,
  getLocalDismissStorageKey,
  type LinearAgentSkillPromptSettings
} from './linear-agent-skill-runtime'
import { useTranslate } from '@/i18n/use-translate'
import { useLinearSkillSetupCheck } from './use-linear-skill-setup-check'
import { useRememberedDismissal } from './use-remembered-dismissal'

const LinearAgentSkillSetupDialog = lazyWithRetry(() => import('./LinearAgentSkillSetupDialog'), {
  reloadKey: 'linear-agent-skill-setup-dialog'
})

type LinearAgentSkillSetupPromptProps = {
  linked: boolean
  remote: boolean
  settings?: LinearAgentSkillPromptSettings | null
  projectRuntime?: ProjectExecutionRuntimeResolution
  currentPlatform?: NodeJS.Platform
}

export function LinearAgentSkillSetupPrompt({
  linked,
  remote,
  settings,
  projectRuntime,
  currentPlatform = getCurrentPlatform()
}: LinearAgentSkillSetupPromptProps): React.JSX.Element | null {
  const t = useTranslate()
  const [setupDialogOpen, setSetupDialogOpen] = useState(false)
  const agentRuntime = useMemo(
    () => getLinearPromptAgentRuntime(settings, currentPlatform, remote, projectRuntime),
    [currentPlatform, projectRuntime, remote, settings]
  )
  const setupCheckIdentity = useMemo(
    () =>
      getLinearPromptSetupCheckIdentity({
        remote,
        runtime: agentRuntime,
        projectRuntime,
        activeRuntimeEnvironmentId: settings?.activeRuntimeEnvironmentId ?? null
      }),
    [agentRuntime, projectRuntime, remote, settings?.activeRuntimeEnvironmentId]
  )
  const skillDiscoveryTarget = useMemo(
    () => getLinearPromptSkillDiscoveryTarget(agentRuntime, projectRuntime),
    [agentRuntime, projectRuntime]
  )
  const localDismissStorageKey = getLocalDismissStorageKey(agentRuntime)
  const [localDismissed, rememberDismissed] = useRememberedDismissal(localDismissStorageKey)
  const skill = useInstalledAgentSkillNames(LINEAR_AGENT_SKILL_NAMES, {
    enabled: linked,
    discoveryTarget: skillDiscoveryTarget,
    sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS
  })
  const updateSkillName = useMemo(
    () => getLinearAgentSkillUpdateTarget(skill.skills, skill.installed).skillName,
    [skill.installed, skill.skills]
  )
  const setupReady = linked && !skill.loading && skill.installed
  const missingSetup = linked && !localDismissed && !skill.loading && !setupReady
  const { result: setupCheckResult, start: startSetupCheck } = useLinearSkillSetupCheck({
    identity: setupCheckIdentity,
    missingSetup,
    setupReady
  })
  const showCheckingModal = setupDialogOpen && setupCheckResult === 'checking'
  const showSuccessModal = setupDialogOpen && setupCheckResult === 'ready'
  const showSetupModal = setupDialogOpen && (missingSetup || showCheckingModal || showSuccessModal)

  const dismissPermanently = (): void => {
    rememberDismissed()
    setSetupDialogOpen(false)
    dismissLinearAgentSkillSetupReminderToast(localDismissStorageKey)
  }

  const closeSuccessModal = (): void => {
    setSetupDialogOpen(false)
    resetLinearAgentSkillSetupReminderToastForRuntime(localDismissStorageKey)
  }

  const snoozeForSession = (): void => {
    snoozeLinearAgentSkillSetupReminderToast(localDismissStorageKey)
    setSetupDialogOpen(false)
  }

  const successDescription = getLinearAgentSkillSetupSuccessDescription(remote, agentRuntime, t)
  const toastTitle = getLinearAgentSkillSetupToastTitle(t)
  const toastDescription = getLinearAgentSkillSetupToastDescription(remote, agentRuntime, t)
  const openSetupDialog = useCallback(() => setSetupDialogOpen(true), [])

  useLinearAgentSkillSetupReminderToast({
    localDismissStorageKey,
    missingSetup,
    setupDialogOpen,
    toastDescription,
    toastTitle,
    openSetupDialog
  })

  if (!showSetupModal) {
    return null
  }

  return (
    <Suspense fallback={null}>
      <LinearAgentSkillSetupDialog
        open
        showSuccess={showSuccessModal}
        successDescription={successDescription}
        updateSkillName={updateSkillName}
        terminalRuntime={agentRuntime}
        installed={skill.installed}
        loading={showCheckingModal || skill.loading}
        error={skill.error}
        onRecheck={async () => {
          startSetupCheck()
          await skill.refresh()
        }}
        onOpenChange={(open) => {
          if (open) {
            setSetupDialogOpen(true)
            return
          }
          if (showSuccessModal) {
            closeSuccessModal()
            return
          }
          snoozeForSession()
        }}
        onDismissPermanently={dismissPermanently}
        onDone={closeSuccessModal}
      />
    </Suspense>
  )
}
