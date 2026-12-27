import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { startWslHostAndReloadProjects } from '@/runtime/hosts/wsl/wsl-host-user-start'
import type { WslHostHold } from '@/runtime/hosts/wsl/use-wsl-host-hold'

/** Stands in for files a stopped distro holds: reading them could boot it, so only this click does. */
export function NativeChatStartHostToLoad({
  hold,
  name
}: {
  hold: WslHostHold
  /** What loads, when the words around the button don't say. */
  name?: string
}): React.JSX.Element {
  const t = useTranslate()
  const text = hold.connecting
    ? t('components.native-chat.hostOutage.connecting', 'Connecting to {{distro}}…', {
        distro: hold.distro
      })
    : t('components.native-chat.hostOutage.startToLoad', 'Start {{distro}} to load', {
        distro: hold.distro
      })
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      disabled={hold.connecting}
      aria-label={name ? `${text}: ${name}` : undefined}
      title={name}
      // Keeps the composer's caret, and so its open file list, where it was.
      onPointerDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.stopPropagation()
        void startWslHostAndReloadProjects(hold.environmentId)
      }}
    >
      {text}
    </Button>
  )
}
