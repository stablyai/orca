// @protected-copy scope=file
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { freeBotToolName } from '../../../../../shared/bot-tools'

/** Says the name is taken, and offers the next free one. */
export function BotToolNameCollision({
  name,
  taken,
  nameTaken,
  onUseName
}: {
  name: string
  taken: ReadonlySet<string>
  /** Settings' own message; a bot tool's without it. */
  nameTaken?: (name: string) => string
  onUseName: (name: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const freeName = freeBotToolName(name, taken)
  return (
    <div className="space-y-2" role="alert">
      <p className="text-xs text-destructive">
        {nameTaken
          ? nameTaken(name)
          : t(
              'settings.bots.tools.details.nameTaken',
              'A tool named {{name}} already exists. Choose another name.',
              { name }
            )}
      </p>
      <Button type="button" variant="secondary" size="sm" onClick={() => onUseName(freeName)}>
        {t('settings.bots.tools.details.useName', 'Use {{name}}', {
          name: freeName
        })}
      </Button>
    </div>
  )
}
