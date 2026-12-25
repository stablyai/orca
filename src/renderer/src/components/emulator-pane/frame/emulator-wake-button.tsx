import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import type { EmulatorControlStream } from '../streaming/use-emulator-control-stream'

export function EmulatorWakeButton({
  controlStream,
  hasFrame
}: {
  controlStream: EmulatorControlStream
  hasFrame: boolean
}) {
  const t = useTranslate()
  return (
    <Button
      variant="theme-accent"
      size="xs"
      className={
        hasFrame
          ? 'absolute right-1 top-1 z-10'
          : 'absolute left-1/2 top-1/2 z-10 -translate-x-1/2 -translate-y-1/2'
      }
      disabled={!controlStream.connected}
      onClick={() => controlStream.scrcpyKeyboard?.sendKey('wake', false)}
    >
      {t('emulator.share.wake', 'Wake screen')}
    </Button>
  )
}
