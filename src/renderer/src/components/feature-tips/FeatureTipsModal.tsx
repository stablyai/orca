import { useState, type JSX } from 'react'
import { getDefaultVoiceSettings } from '#shared/orca-profiles/constants'
import { useAppStore } from '@/store'
import { setUpDictation } from '../settings/voice/first-run-setup'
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
import { getFeatureTipForModal } from './feature-tip-modal-state'
import { localizeFeatureTip } from './feature-tip-copy'
import {
  getOrcaCliFeatureTipTelemetrySource,
  trackChatUiFeatureTipAction,
  trackCmdJPaletteFeatureTipAcknowledged
} from './feature-tip-telemetry'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { SessionSearchTipDialog } from './SessionSearchTipDialog'
import { useCliTipSetup } from './use-cli-tip-setup'
import { useSessionSearchTipSetup } from './use-session-search-tip-setup'
import { VoiceDictationTipDialog } from './VoiceDictationTipDialog'
import { appStoreActions } from '@/store/actions'

export default function FeatureTipsModal(): JSX.Element | null {
  const t = useTranslate()
  const activeModal = useAppStoreKey('activeModal')
  const closeModal = appStoreActions.closeModal
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const settings = useAppStoreKey('settings')
  const updateSettings = appStoreActions.updateSettings
  const seenTipIds = useAppStoreKey('featureTipsSeenIds')
  const featureInteractions = useAppStoreKey('featureInteractions')
  const chatUiLaunchTipVariant = useAppStoreKey('chatUiLaunchTipVariant') ?? 'none'
  const markFeatureTipsSeen = appStoreActions.markFeatureTipsSeen
  const modalData = useAppStoreKey('modalData')
  const showAiVaultSearch = appStoreActions.showAiVaultSearch
  const [primaryBusy, setPrimaryBusy] = useState(false)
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
  const currentTip = rawTip ? localizeFeatureTip(rawTip, t) : null
  const sessionSearchSetup = useSessionSearchTipSetup({
    dialogOpen: isOpen && currentTip?.id === 'agent-session-search'
  })
  const {
    skillTerminalOpen,
    start: startCliSetup,
    cancel: cancelCliSetup
  } = useCliTipSetup({
    activeModal,
    setBusy: setPrimaryBusy,
    onNeedsAttention: () => {
      closeModal()
      openSettingsTarget({ pane: 'general', repoId: null, sectionId: 'cli' })
      openSettingsPage()
    }
  })

  const markCurrentTipSeen = (): void => {
    if (currentTip) {
      markFeatureTipsSeen([currentTip.id])
    }
  }

  const handleSkip = (): void => {
    cancelCliSetup()
    markCurrentTipSeen()
    setPrimaryBusy(false)
    closeModal()
  }

  const handleOpenChange = (open: boolean): void => {
    if (!open) {
      if (currentTip?.id === 'chat-ui-here') {
        trackChatUiFeatureTipAction(chatUiLaunchTipVariant, 'dismissed')
      }
      handleSkip()
    }
  }

  const leaveForSettings = (pane: 'shortcuts' | 'voice' | 'session-history'): void => {
    // Dismiss before opening Settings so closing Settings cannot resurrect the tip.
    markCurrentTipSeen()
    closeModal()
    openSettingsTarget({ pane, repoId: null })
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
        closeModal()
        const readVoice = () => useAppStore.getState().settings?.voice ?? getDefaultVoiceSettings()
        await setUpDictation({
          readVoice,
          readUiLanguage: () => useAppStore.getState().settings?.uiLanguage,
          updateVoiceSettings: (patch) => updateSettings({ voice: { ...readVoice(), ...patch } }),
          refreshModelStates: appStoreActions.refreshModelStates
        })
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
        await startCliSetup(getOrcaCliFeatureTipTelemetrySource(modalData.source))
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
        onRebindClick={() => leaveForSettings('shortcuts')}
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
        onSettingsClick={() => leaveForSettings('session-history')}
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
      onVoiceSettingsClick={() => leaveForSettings('voice')}
    />
  )
}
