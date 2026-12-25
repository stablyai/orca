// @protected-copy scope=file
// Why: a language pack must not reword this destructive action, on screen or for screen readers.
import type React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

export function ResourcePtyEndAllButton({
  groupName,
  disabled,
  checking,
  onClick
}: {
  groupName: string
  disabled: boolean
  checking: boolean
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button
      variant="ghost-destructive"
      size="xs-compact"
      disabled={disabled}
      hidden={checking}
      onClick={onClick}
      aria-label={t('resourceManager.pty.endAllNamed', 'End all PTYs in {{group}}', {
        group: groupName
      })}
      className={cn(
        'hidden',
        !checking && 'group-has-[:focus-visible]/line:inline-flex group-hover/line:inline-flex'
      )}
    >
      {t('resourceManager.pty.endAll', 'End all')}
    </Button>
  )
}
