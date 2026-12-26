import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { isEmulatorFrameChoice, type EmulatorFrameChoice } from './emulator-frame-choice'

export type EmulatorFrameSelection = {
  frame: EmulatorFrameChoice
  onFrameChange: (frame: EmulatorFrameChoice) => void
}

export function EmulatorFrameRadioGroup({ frame, onFrameChange }: EmulatorFrameSelection) {
  const t = useTranslate()
  return (
    <DropdownMenuRadioGroup
      value={frame}
      onValueChange={(value) => {
        if (isEmulatorFrameChoice(value)) {
          onFrameChange(value)
        }
      }}
    >
      <DropdownMenuRadioItem value="match">
        {t('emulator.frame.match', 'Match device')}
      </DropdownMenuRadioItem>
      <DropdownMenuRadioItem value="ios">{t('emulator.frame.ios', 'iOS')}</DropdownMenuRadioItem>
      <DropdownMenuRadioItem value="android">
        {t('emulator.frame.android', 'Android')}
      </DropdownMenuRadioItem>
      <DropdownMenuRadioItem value="none">
        {t('emulator.frame.none', 'No frame')}
      </DropdownMenuRadioItem>
    </DropdownMenuRadioGroup>
  )
}
