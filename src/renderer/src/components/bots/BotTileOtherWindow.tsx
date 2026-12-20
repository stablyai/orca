import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  claimWindowItem,
  currentWindowKey,
  focusWindowByKey
} from '@/lib/workspace/ownership/window-ownership-client'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../../shared/bot-types'
import { toast } from 'sonner'

export function BotTileOtherWindow({
  windowKey,
  bot
}: {
  windowKey: string
  bot: Bot
}): React.JSX.Element {
  const t = useTranslate()
  const focus = (): void => {
    void focusWindowByKey(windowKey)
      .then((focused) => {
        if (!focused) {
          toast.error(t('bots.tiles.focusWindowFailed', 'Could not focus window'))
        }
      })
      .catch((error: unknown) =>
        toast.error(
          error instanceof Error
            ? error.message
            : t('bots.tiles.focusWindowFailed', 'Could not focus window')
        )
      )
  }
  const moveBack = (): void => {
    void claimWindowItem(
      {
        kind: 'bot',
        hostId: bot.hostId,
        botId: bot.id,
        homeWorkspaceKey: folderWorkspaceKey(bot.folderWorkspaceId)
      },
      { windowKey: currentWindowKey() }
    )
      .then((result) => {
        if (!result.ok) {
          toast.error(t('bots.tiles.moveBackFailed', 'Could not move bot back'))
        }
      })
      .catch((error: unknown) =>
        toast.error(
          error instanceof Error
            ? error.message
            : t('bots.tiles.moveBackFailed', 'Could not move bot back')
        )
      )
  }
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
      <span>{t('bots.tiles.openInAnotherWindow', 'Open in another window')}</span>
      <div className="flex gap-2">
        <Button variant="outline" onClick={focus}>
          {t('bots.tiles.focusWindow', 'Focus Window')}
        </Button>
        <Button variant="outline" onClick={moveBack}>
          {t('bots.tiles.moveBack', 'Move Back')}
        </Button>
      </div>
    </div>
  )
}
