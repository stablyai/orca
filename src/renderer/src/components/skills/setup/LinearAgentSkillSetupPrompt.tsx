import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'
import {
  GLOBAL_AGENT_SKILL_SOURCE_KINDS,
  useInstalledAgentSkillNames
} from '@/hooks/skills/discovery/useInstalledAgentSkills'
import { LINEAR_AGENT_SKILL_NAMES } from '@/lib/skills/installation/agent-feature-skill-names'
import { getLinearAgentSkillUpdateTarget } from '@/hooks/skills/installation/linear-agent-skill-update-target'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import {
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
  readLocalDismissed,
  type LinearAgentSkillPromptSettings
} from './linear-agent-skill-runtime'
import { useTranslate } from '@/i18n/use-translate'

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

type SetupCheckResult = 'idle' | 'checking' | 'ready'

export function LinearAgentSkillSetupPrompt({
  linked,
  remote,
  settings,
  projectRuntime,
  currentPlatform = getCurrentPlatform()
}: LinearAgentSkillSetupPromptProps): React.JSX.Element | null {
  const t = useTranslate()
  const [setupDialogOpen, setSetupDialogOpen] = useState(false)
  const [setupCheckResult, setSetupCheckResult] = useState<SetupCheckResult>('idle')
  const [activeSetupCheckIdentity, setActiveSetupCheckIdentity] = useState<string | null>(null)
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
  const [localDismissed, setLocalDismissed] = useState(() =>
    readLocalDismissed(localDismissStorageKey)
  )
  const [previousDismissStorageKey, setPreviousDismissStorageKey] = useState(localDismissStorageKey)
  // Read runtime-scoped dismissal before paint so switching targets cannot flash the previous prompt state.
  if (localDismissStorageKey !== previousDismissStorageKey) {
    setPreviousDismissStorageKey(localDismissStorageKey)
    setLocalDismissed(readLocalDismissed(localDismissStorageKey))
  }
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
  const explicitCheckMatchesContext = activeSetupCheckIdentity === setupCheckIdentity
  const showCheckingModal =
    setupDialogOpen && setupCheckResult === 'checking' && explicitCheckMatchesContext
  const showSuccessModal =
    setupDialogOpen && setupCheckResult === 'ready' && explicitCheckMatchesContext
  const showSetupModal = setupDialogOpen && (missingSetup || showCheckingModal || showSuccessModal)

  useEffect(() => {
    if (setupCheckResult === 'idle') {
      return
    }
    if (!explicitCheckMatchesContext) {
      setSetupCheckResult('idle')
      setActiveSetupCheckIdentity(null)
      return
    }
    if (setupCheckResult === 'checking' && setupReady) {
      setSetupCheckResult('ready')
      return
    }
    if (missingSetup) {
      setSetupCheckResult('idle')
    }
  }, [explicitCheckMatchesContext, missingSetup, setupCheckResult, setupReady])
  const dismissPermanently = (): void => {
    localStorage.setItem(localDismissStorageKey, '1')
    setLocalDismissed(true)
    setSetupDialogOpen(false)
    dismissLinearAgentSkillSetupReminderToast(localDismissStorageKey)
  }

  const closeSuccessModal = (): void => {
    setSetupDialogOpen(false)
    resetLinearAgentSkillSetupReminderToastForRuntime(localDismissStorageKey)
  }

  const successDescription = remote
    ? t(
        'auto.components.sidebar.LinearAgentSkillSetupPrompt.successDescriptionRemote',
        'Host agents can now use linked Linear tickets. Remote agent environments may still need their own setup.'
      )
    : agentRuntime.runtime === 'wsl'
      ? t(
          'auto.components.sidebar.LinearAgentSkillSetupPrompt.successDescriptionWsl',
          'WSL agents can now use linked Linear tickets from this workspace.'
        )
      : t(
          'auto.components.sidebar.LinearAgentSkillSetupPrompt.successDescription',
          'Agents can now read and update linked Linear tickets from this workspace.'
        )
  const snoozeForSession = (): void => {
    snoozeLinearAgentSkillSetupReminderToast(localDismissStorageKey)
    setSetupDialogOpen(false)
  }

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
          setActiveSetupCheckIdentity(setupCheckIdentity)
          setSetupCheckResult('checking')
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
