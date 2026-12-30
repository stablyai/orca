import type React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  getSetAsideAccessibleLabel,
  getSetAsideButtonLabel
} from '@/runtime/hosts/wsl/wsl-host-set-aside-copy'

export function WslHostSetAsideButton({
  distro,
  disabled = false,
  onClick
}: {
  distro: string
  disabled?: boolean
  onClick: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      aria-label={getSetAsideAccessibleLabel(distro, t)}
      aria-haspopup="dialog"
      disabled={disabled}
      onClick={onClick}
    >
      {getSetAsideButtonLabel(t)}
    </Button>
  )
}
