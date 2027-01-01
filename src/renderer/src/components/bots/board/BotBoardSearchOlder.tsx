import { useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { botErrorMessage } from '../core/bot-presentation'

/** Only loaded items are searched: older closed ones come a page at a time. */
export function BotBoardSearchOlder({
  onRead
}: {
  onRead: () => Promise<unknown>
}): React.JSX.Element {
  const t = useTranslate()
  const [reading, setReading] = useState(false)
  return (
    <Button
      variant="ghost-muted-inset"
      size="xs-compact"
      className="self-start"
      aria-disabled={reading}
      onClick={() => {
        if (reading) {
          return
        }
        setReading(true)
        void onRead()
          .catch((error: unknown) => toast.error(botErrorMessage(error)))
          .finally(() => setReading(false))
      }}
    >
      {reading ? <LoaderCircle className="size-3 animate-spin" /> : null}
      {t('bots.board.searchOlder', 'Search older items')}
    </Button>
  )
}
