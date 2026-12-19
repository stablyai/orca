import { useContext } from 'react'
import { Volume1, Volume2, VolumeX } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatModSitesContext } from '../../native-chat-mod-panes-context'
import { setModSoundMode, useModSoundMode, type ModSoundMode } from './mod-sound-preference'
import { useModSound } from './use-mod-sound'

const ICONS = { off: VolumeX, all: Volume2, cues: Volume1 }

/** Turns the sound of the chat's mod theme on and off; absent while the theme has none. */
export function NativeChatModSoundButton(): React.JSX.Element | null {
  const t = useTranslate()
  const sound = useModSound(useContext(NativeChatModSitesContext))
  const mode = useModSoundMode()
  if (sound === null) {
    return null
  }
  const hasCues = Object.keys(sound.cues).length > 0
  // Short cues first: a background sound that never stops is asked for on its own.
  const next: ModSoundMode =
    mode === 'off' ? (hasCues ? 'cues' : 'all') : mode === 'cues' && sound.ambience ? 'all' : 'off'
  const label = {
    all: t('components.native-chat.modPanes.soundAmbience', 'Add the theme’s background sound'),
    cues: t('components.native-chat.modPanes.soundCues', 'Play the theme’s sounds'),
    off: t('components.native-chat.modPanes.soundOff', 'Turn the theme’s sound off')
  }[next]
  const Icon = ICONS[mode]
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="pane-title"
          size="icon-xs"
          aria-label={label}
          aria-pressed={mode !== 'off'}
          onClick={(event) => {
            event.stopPropagation()
            setModSoundMode(next)
          }}
        >
          <Icon className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
