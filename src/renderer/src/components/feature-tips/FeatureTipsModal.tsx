import { useEffect, useRef, useState, type JSX } from 'react'
import { toast } from 'sonner'
import { getDefaultVoiceSettings } from '../../../../shared/orca-profiles/constants'
import {
  ORCHESTRATION_ENABLED_STORAGE_KEY,
  ORCHESTRATION_SETUP_DISMISSED_STORAGE_KEY,
  notifyOrchestrationSetupStateChanged
} from '@/lib/skills/orchestration-setup-state'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ChatUiHereTipDialog } from './ChatUiHereTipDialog'
import { BotsTeammateTipDialog } from './BotsTeammateTipDialog'
import { NewBotDialog } from '../bots/create/NewBotDialog'
import { useBotsEnabled, useHasBot } from '@/lib/bot-catalog'
import {
  setAgentDefaultSurfaceFromFeatureTip,
  openChatUiFeatureTipSettings
} from './chat-ui-here-actions'
import { CliSetupTipDialog } from './CliSetupTipDialog'
import { CmdJPaletteTipDialog } from './CmdJPaletteTipDialog'
import { installCliFromFeatureTip } from './feature-tip-cli-install-action'
import { getFeatureTipForModal } from './feature-tip-modal-state'
import { localizeFeatureTip } from './feature-tip-copy'
import {
  getOrcaCliFeatureTipTelemetrySource,
  trackChatUiFeatureTipAction,
  trackCmdJPaletteFeatureTipAcknowledged,
  trackOrcaCliFeatureTipSetupClicked,
  trackOrcaCliFeatureTipSetupResult
} from './feature-tip-telemetry'
import { useMountedRef } from '@/hooks/useMountedRef'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { formatCliUserFacingDetail } from '@/lib/cli/cli-user-facing-detail'
import { SessionSearchTipDialog } from './SessionSearchTipDialog'
import { useSessionSearchTipSetup } from './use-session-search-tip-setup'
import { VoiceDictationTipDialog } from './VoiceDictationTipDialog'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'

async function setUpVoiceFromTip(setPrimaryBusy: (busy: boolean) => void): Promise<void> {
  setPrimaryBusy(true)
  const readVoice = () => useAppStore.getState().settings?.voice ?? getDefaultVoiceSettings()
  try {
    const { setUpVoice } = await import('../settings/voice/first-run-setup')
    await setUpVoice({
      readVoice,
      updateVoice: (updates) =>
        appStoreActions.updateSettings({ voice: { ...readVoice(), ...updates } }),
      refresh: appStoreActions.refreshModelStates,
      markSeen: appStoreActions.markFeatureTipsSeen
    })
  } finally {
    setPrimaryBusy(false)
  }
}

export default function FeatureTipsModal(): JSX.Element | null {
  const t = useTranslate()
  const activeModal = useAppStoreKey('activeModal')
  const closeModal = appStoreActions.closeModal
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const settings = useAppStoreKey('settings')
  const seenTipIds = useAppStoreKey('featureTipsSeenIds')
  const featureInteractions = useAppStoreKey('featureInteractions')
  const chatUiLaunchTipVariant = useAppStoreKey('chatUiLaunchTipVariant') ?? 'none'
  const markFeatureTipsSeen = appStoreActions.markFeatureTipsSeen
  const modalData = useAppStoreKey('modalData')
  const showAiVaultSearch = appStoreActions.showAiVaultSearch
  const mountedRef = useMountedRef()
  const activeModalRef = useRef(activeModal)
  const setupRequestIdRef = useRef(0)
  const [primaryBusy, setPrimaryBusy] = useState(false)
  const [skillTerminalOpen, setSkillTerminalOpen] = useState(false)
  // Outlives the tip, which closes as the New bot dialog opens.
  const [newBotOpen, setNewBotOpen] = useState(false)
  const isOpen = activeModal === 'feature-tips'
  const botsEnabled = useBotsEnabled()
  const hasBot = useHasBot(botsEnabled && !isWebClientLocation())
  const rawTip = getFeatureTipForModal({
    cliInstalled: true,
    hasBot,
    modalData,
    seenTipIds,
    featureInteractions,
    chatUiLaunchTipVariant,
    settings,
    webClient: isWebClientLocation(),
    botsEnabled
  })
  const currentTip = rawTip ? localizeFeatureTip(rawTip) : null
  const sessionSearchSetup = useSessionSearchTipSetup({
    dialogOpen: isOpen && currentTip?.id === 'agent-session-search'
  })

  useEffect(() => {
    activeModalRef.current = activeModal
  }, [activeModal])

  const markCurrentTipSeen = (): void => {
    if (currentTip) {
      markFeatureTipsSeen([currentTip.id])
    }
  }

  const handleOpenChange = (open: boolean): void => {
    if (!open) {
      if (currentTip?.id === 'chat-ui-here') {
        trackChatUiFeatureTipAction(chatUiLaunchTipVariant, 'dismissed')
      }
      setupRequestIdRef.current += 1
      markCurrentTipSeen()
      setSkillTerminalOpen(false)
      setPrimaryBusy(false)
      closeModal()
    }
  }

  const handleSkip = (): void => {
    setupRequestIdRef.current += 1
    markCurrentTipSeen()
    setSkillTerminalOpen(false)
    setPrimaryBusy(false)
    closeModal()
  }

  const openCliSettings = (): void => {
    openSettingsTarget({ pane: 'general', repoId: null, sectionId: 'cli' })
    openSettingsPage()
  }

  const openShortcutsSettings = (): void => {
    // Dismiss before opening Settings so closing Settings cannot resurrect the tip.
    markCurrentTipSeen()
    closeModal()
    openSettingsTarget({ pane: 'shortcuts', repoId: null })
    openSettingsPage()
  }

  const openVoiceSettings = (): void => {
    markCurrentTipSeen()
    closeModal()
    openSettingsTarget({ pane: 'voice', repoId: null })
    openSettingsPage()
  }

  const openSessionSearchSettings = (): void => {
    markCurrentTipSeen()
    closeModal()
    openSettingsTarget({ pane: 'session-history', repoId: null })
    openSettingsPage()
  }

  const handleTerminalChoice = async (): Promise<void> => {
    if (chatUiLaunchTipVariant === 'chat-ui-on') {
      handleSkip()
      await setAgentDefaultSurfaceFromFeatureTip('terminal')
      return
    }
    trackChatUiFeatureTipAction(chatUiLaunchTipVariant, 'stay_in_terminal')
    handleSkip()
  }

  const openAgentSettings = (): void => {
    trackChatUiFeatureTipAction(chatUiLaunchTipVariant, 'open_settings')
    markCurrentTipSeen()
    closeModal()
    openChatUiFeatureTipSettings()
  }

  const enableOrchestrationSkillSetup = (): void => {
    localStorage.setItem(ORCHESTRATION_ENABLED_STORAGE_KEY, '1')
    localStorage.removeItem(ORCHESTRATION_SETUP_DISMISSED_STORAGE_KEY)
    notifyOrchestrationSetupStateChanged()
  }

  const handlePrimaryAction = async (): Promise<void> => {
    if (!currentTip) {
      return
    }

    markFeatureTipsSeen([currentTip.id])
    switch (currentTip.action) {
      case 'use-chat-ui': {
        closeModal()
        if (chatUiLaunchTipVariant !== 'chat-ui-off') {
          trackChatUiFeatureTipAction(chatUiLaunchTipVariant, 'dismissed')
          break
        }
        await setAgentDefaultSurfaceFromFeatureTip('chat')
        break
      }
      case 'create-bot': {
        closeModal()
        setNewBotOpen(true)
        break
      }
      case 'learn-cmd-j-palette': {
        trackCmdJPaletteFeatureTipAcknowledged(
          getOrcaCliFeatureTipTelemetrySource(modalData.source)
        )
        closeModal()
        break
      }
      case 'enable-voice': {
        await setUpVoiceFromTip(setPrimaryBusy)
        closeModal()
        openSettingsTarget({ pane: 'voice', repoId: null })
        openSettingsPage()
        break
      }
      case 'enable-session-search': {
        if (sessionSearchSetup.stage === 'offer') {
          // Why: stay open through the first index so search is never offered half-built.
          setPrimaryBusy(true)
          await sessionSearchSetup.enable()
          setPrimaryBusy(false)
          break
        }
        closeModal()
        if (sessionSearchSetup.stage === 'ready') {
          showAiVaultSearch()
        }
        break
      }
      case 'setup-cli': {
        const setupRequestId = setupRequestIdRef.current + 1
        setupRequestIdRef.current = setupRequestId
        // Closing this lazily mounted modal does not unmount it; ignore dismissed installs’ async results.
        const canApplySetupResult = (): boolean =>
          mountedRef.current &&
          activeModalRef.current === 'feature-tips' &&
          setupRequestIdRef.current === setupRequestId
        const telemetrySource = getOrcaCliFeatureTipTelemetrySource(modalData.source)
        trackOrcaCliFeatureTipSetupClicked(telemetrySource)
        setPrimaryBusy(true)
        try {
          const result = await installCliFromFeatureTip(() => window.api.cli.install())
          if (result.kind === 'installed') {
            trackOrcaCliFeatureTipSetupResult(telemetrySource, 'installed')
            if (!canApplySetupResult()) {
              return
            }
            enableOrchestrationSkillSetup()
            toast.success(
              t(
                'auto.components.feature.tips.FeatureTipsModal.ce13a742d0',
                'Registered `orca` in PATH.'
              )
            )
            setSkillTerminalOpen(true)
            return
          }

          trackOrcaCliFeatureTipSetupResult(telemetrySource, 'needs_attention')
          if (!canApplySetupResult()) {
            return
          }
          toast.warning(
            t(
              'auto.components.feature.tips.FeatureTipsModal.1da82af45b',
              'Orca CLI needs attention'
            ),
            {
              description:
                formatCliUserFacingDetail(result.status.detail) ||
                t(
                  'auto.components.feature.tips.FeatureTipsModal.d1a86c7eb5',
                  'Open Settings to finish CLI setup.'
                )
            }
          )
          closeModal()
          openCliSettings()
        } catch (error) {
          const message =
            error instanceof Error
              ? error.message
              : t(
                  'auto.components.feature.tips.FeatureTipsModal.cliInstallFailed',
                  'Failed to install Orca CLI.'
                )
          if (
            import.meta.env.DEV &&
            message.includes('Development mode uses a generated launcher for validation only')
          ) {
            trackOrcaCliFeatureTipSetupResult(telemetrySource, 'dev_preview')
            if (!canApplySetupResult()) {
              return
            }
            enableOrchestrationSkillSetup()
            toast.info(
              t(
                'auto.components.feature.tips.FeatureTipsModal.53905bd076',
                'Development preview: opening skills setup terminal.'
              )
            )
            setSkillTerminalOpen(true)
            return
          }

          trackOrcaCliFeatureTipSetupResult(telemetrySource, 'failed')
          if (canApplySetupResult()) {
            toast.error(formatCliUserFacingDetail(message) || message)
          }
        } finally {
          if (canApplySetupResult()) {
            setPrimaryBusy(false)
          }
        }
      }
    }
  }

  if (newBotOpen) {
    return <NewBotDialog open onOpenChange={setNewBotOpen} />
  }

  if (!isOpen || !currentTip) {
    return null
  }

  if (currentTip.action === 'setup-cli') {
    return (
      <CliSetupTipDialog
        open={isOpen}
        tip={currentTip}
        primaryBusy={primaryBusy}
        skillTerminalOpen={skillTerminalOpen}
        onOpenChange={handleOpenChange}
        onPrimaryAction={() => void handlePrimaryAction()}
        onSkip={handleSkip}
      />
    )
  }

  if (currentTip.action === 'use-chat-ui') {
    if (chatUiLaunchTipVariant === 'none') {
      return null
    }
    return (
      <ChatUiHereTipDialog
        open={isOpen}
        tip={currentTip}
        variant={chatUiLaunchTipVariant}
        swapButtons={
          settings?.telemetry?.chatUiLaunchTipButtonEmphasis === 'swapped' ||
          settings?.telemetry?.chatUiLaunchTipCohort === 'treatment-swapped-buttons'
        }
        onOpenChange={handleOpenChange}
        onPrimaryAction={() => void handlePrimaryAction()}
        onSkip={() => void handleTerminalChoice()}
        onSettingsClick={openAgentSettings}
      />
    )
  }

  if (currentTip.action === 'create-bot') {
    return (
      <BotsTeammateTipDialog
        open={isOpen}
        tip={currentTip}
        onOpenChange={handleOpenChange}
        onPrimaryAction={() => void handlePrimaryAction()}
      />
    )
  }

  if (currentTip.action === 'learn-cmd-j-palette') {
    return (
      <CmdJPaletteTipDialog
        open={isOpen}
        tip={currentTip}
        primaryBusy={primaryBusy}
        onOpenChange={handleOpenChange}
        onPrimaryAction={() => void handlePrimaryAction()}
        onSkip={handleSkip}
        onRebindClick={openShortcutsSettings}
      />
    )
  }

  if (currentTip.action === 'enable-session-search') {
    return (
      <SessionSearchTipDialog
        open={isOpen}
        tip={currentTip}
        primaryBusy={primaryBusy}
        onOpenChange={handleOpenChange}
        onPrimaryAction={() => void handlePrimaryAction()}
        onSettingsClick={openSessionSearchSettings}
        stage={sessionSearchSetup.stage}
        status={sessionSearchSetup.status}
      />
    )
  }

  if (currentTip.action !== 'enable-voice') {
    currentTip.action satisfies never
    return null
  }

  return (
    <VoiceDictationTipDialog
      open={isOpen}
      tip={currentTip}
      primaryBusy={primaryBusy}
      onOpenChange={handleOpenChange}
      onPrimaryAction={() => void handlePrimaryAction()}
      onSkip={handleSkip}
      onVoiceSettingsClick={openVoiceSettings}
    />
  )
}
