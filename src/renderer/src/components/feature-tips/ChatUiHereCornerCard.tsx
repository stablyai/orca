import { useEffect, useRef, useState, type JSX, type MouseEvent } from 'react'
import { FEATURE_TIPS } from '#shared/feature-education/feature-tips'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ChatSurfacePreview } from '../agent/launch-settings/ChatSurfacePreview'
import { getChatUiHereVariantCopy } from './chat-ui-here-copy'
import { FeatureTipActions } from './FeatureTipActions'
import { FeatureTipSettingsLine } from './FeatureTipDialogFrame'
import { ChatUiSwitchedCornerNote } from './ChatUiSwitchedCornerNote'
import { trackChatUiFeatureTipAction } from './feature-tip-telemetry'
import {
  setAgentDefaultSurfaceFromFeatureTip,
  openChatUiFeatureTipSettings
} from './chat-ui-here-actions'

type CornerCardState =
  | { stage: 'prompt' | 'saving' }
  | { stage: 'switched'; focusSettings: boolean }

/** The nonblocking launch card for terminal-default profiles, sharing the tip's copy and a compact chat preview. */
export function ChatUiHereCornerCard({
  onAnsweringChange,
  onClose
}: {
  /** Before the choice is saved, which itself ends the tip. */
  onAnsweringChange: (answering: boolean) => void
  onClose: () => void
}): JSX.Element | null {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const settings = useAppStoreKey('settings')
  const [state, setState] = useState<CornerCardState>({ stage: 'prompt' })
  const focusSwitchedNote = useRef(false)

  useEffect(() => {
    if (state.stage !== 'saving') {
      return
    }
    // Disabling the save button drops focus to body; cancel restoration if the user moves on.
    const cancelFocusTransfer = (): void => {
      focusSwitchedNote.current = false
    }
    document.addEventListener('focusin', cancelFocusTransfer)
    document.addEventListener('pointerdown', cancelFocusTransfer)
    return () => {
      document.removeEventListener('focusin', cancelFocusTransfer)
      document.removeEventListener('pointerdown', cancelFocusTransfer)
    }
  }, [state.stage])

  const tip = FEATURE_TIPS.find((entry) => entry.id === 'chat-ui-here')
  if (!tip) {
    return null
  }
  if (state.stage === 'switched') {
    return <ChatUiSwitchedCornerNote onClose={onClose} focusSettings={state.focusSettings} />
  }
  const { paragraphs, secondaryLabel, primaryLabel } = getChatUiHereVariantCopy('chat-ui-off', t)
  const [intro = ''] = paragraphs

  const handleUseChatUi = async (event: MouseEvent<HTMLButtonElement>): Promise<void> => {
    if (state.stage !== 'prompt') {
      return
    }
    focusSwitchedNote.current = event.detail === 0 && document.activeElement === event.currentTarget
    setState({ stage: 'saving' })
    onAnsweringChange(true)
    const result = await setAgentDefaultSurfaceFromFeatureTip('chat', { confirmWithToast: false })
    if (!mountedRef.current) {
      return
    }
    if (result === 'reported') {
      // The notice already told the user what changed; a second confirmation would contradict it.
      onClose()
      return
    }
    if (result === 'failed') {
      onAnsweringChange(false)
    }
    setState(
      result === 'saved'
        ? { stage: 'switched', focusSettings: focusSwitchedNote.current }
        : { stage: 'prompt' }
    )
  }

  const handleStayInTerminal = (): void => {
    trackChatUiFeatureTipAction('chat-ui-off', 'stay_in_terminal')
    onClose()
  }

  const handleDismiss = (): void => {
    trackChatUiFeatureTipAction('chat-ui-off', 'dismissed')
    onClose()
  }

  const handleOpenSettings = (): void => {
    trackChatUiFeatureTipAction('chat-ui-off', 'open_settings')
    onClose()
    openChatUiFeatureTipSettings()
  }

  return (
    <Card role="complementary" aria-labelledby="chat-ui-here-corner-heading" className="relative">
      <NoticeCloseButton
        label={t('featureTips.chatUiHere.dismiss', 'Dismiss')}
        onClick={handleDismiss}
      />
      <CardHeader>
        <CardTitle id="chat-ui-here-corner-heading">
          {t('featureTips.chatUiHere.title', 'Chat UI is here')}
        </CardTitle>
      </CardHeader>

      <div
        aria-hidden="true"
        className="h-[17rem] border-y border-border bg-[color-mix(in_srgb,var(--foreground)_7%,var(--card))] p-3 dark:bg-[color-mix(in_srgb,var(--foreground)_14%,var(--card))]"
      >
        <ChatSurfacePreview />
      </div>

      <CardContent>
        <div className="space-y-3">
          <CardDescription>
            <span className="block space-y-2">
              <span className="block">{intro}</span>
              <FeatureTipSettingsLine
                text={t(
                  'featureTips.chatUiHere.changeInSettings',
                  'Change anytime in <link>Settings → Chat & voice → Chat UI</link>.'
                )}
                onClick={handleOpenSettings}
              />
            </span>
          </CardDescription>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <FeatureTipActions
              currentTip={tip}
              primaryBusy={state.stage === 'saving'}
              swapButtons={
                settings?.telemetry?.chatUiLaunchTipButtonEmphasis === 'swapped' ||
                settings?.telemetry?.chatUiLaunchTipCohort === 'treatment-swapped-buttons'
              }
              onPrimaryAction={(event) => void handleUseChatUi(event)}
              onSkip={handleStayInTerminal}
              showSkip={secondaryLabel !== null}
              secondaryLabel={secondaryLabel ?? undefined}
              fullWidth
              label={primaryLabel}
            />
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
