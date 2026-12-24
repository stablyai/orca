import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { useAppStore } from '@/store'
import { Button } from '@/components/ui/button'
import { appStoreActions } from '@/store/actions'
import { useTranslate } from '@/i18n/use-translate'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { openVoiceSettings } from '../dictation/dictation-toasts'
import { isSpeechModelReady } from '../dictation/speech-model-update-target'
import {
  liveCallAudioDestination,
  liveCallShowsTextWhileSpeaking,
  useSpeechCatalog
} from './live-call-models'
import { useLiveCall } from './live-call-store'

/** Names the speech model the call uses and where its audio goes; opens to switch model mid-call. */
export function LiveCallModelMenu(): React.JSX.Element | null {
  const t = useTranslate()
  const modelId = useLiveCall((state) => state.modelId)
  const catalog = useSpeechCatalog()
  const [readyIds, setReadyIds] = useState<ReadonlySet<string>>(new Set())
  const model = catalog.find((candidate) => candidate.id === modelId)
  if (!model) {
    return null
  }
  const loadReady = (open: boolean): void => {
    if (!open) {
      return
    }
    void window.api.speech
      .getModelStates()
      .then((states) =>
        setReadyIds(new Set(states.filter(isSpeechModelReady).map((state) => state.id)))
      )
      .catch(() => undefined)
  }
  const choose = (id: string): void => {
    const voice = useAppStore.getState().settings?.voice
    if (voice && id !== voice.sttModel) {
      void appStoreActions.updateSettings({ voice: { ...voice, sttModel: id } })
    }
  }
  const destination = liveCallAudioDestination(model)
  const choices = catalog.filter(
    (candidate) =>
      candidate.id === model.id || (readyIds.has(candidate.id) && !candidate.replacedBy)
  )
  return (
    <DropdownMenu onOpenChange={loadReady}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost-muted"
          size="xs"
          aria-label={t('components.live-call.model.label', 'Speech model: {{model}}. {{audio}}', {
            model: model.label,
            audio: destination
          })}
          className="min-w-0"
        >
          <span className="truncate">
            {model.label} · {destination}
          </span>
          <ChevronDown aria-hidden className="size-3 shrink-0" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="max-w-80">
        <DropdownMenuLabel>
          {t('components.live-call.model.heading', 'Speech model for dictation and calls')}
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={model.id} onValueChange={choose}>
          {choices.map((choice) => (
            <DropdownMenuRadioItem key={choice.id} value={choice.id}>
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{choice.label}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {liveCallShowsTextWhileSpeaking(choice)
                    ? t('components.live-call.model.liveText', 'Text while you speak')
                    : t('components.live-call.model.pauseText', 'Text after each pause')}
                  {' · '}
                  {liveCallAudioDestination(choice)}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={openVoiceSettings}>
          {t('components.live-call.model.settings', 'Voice settings…')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
