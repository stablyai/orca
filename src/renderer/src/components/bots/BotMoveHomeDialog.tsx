import { useId } from 'react'
import { Button } from '@/components/ui/button'
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { isBotHomeFolderName } from '../../../../shared/bots/bot-home-folder-name'
import type { Bot } from '../../../../shared/bot-types'

export type BotHomeMoveView = { from: string; to: string; rollback: boolean }
export function BotMoveHomeDialog({
  bot,
  folder,
  move,
  busy,
  error,
  onFolderChange,
  onCancel,
  onSubmit
}: {
  bot: Pick<Bot, 'paused' | 'folder'>
  folder: string
  move: BotHomeMoveView | null
  busy: boolean
  error: string | null
  onFolderChange: (value: string) => void
  onCancel: () => void
  onSubmit: (rollback: boolean) => void
}) {
  const t = useTranslate()
  const id = useId()
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{t('bots.moveHome.title', 'Move bot home')}</DialogTitle>
        <DialogDescription>
          {t(
            'bots.moveHome.description',
            'Choose a folder name inside this computer’s registered bots root. The bot keeps its name, chats, instructions and saved tools.'
          )}
        </DialogDescription>
      </DialogHeader>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          onSubmit(false)
        }}
        className="space-y-4"
      >
        {!bot.paused ? (
          <p className="text-sm">
            {t(
              'bots.moveHome.pause',
              'Pause this bot in Bot settings first. Sleep its chats and close its terminals and editor files before moving.'
            )}
          </p>
        ) : null}
        {move ? (
          <p className="text-sm" role="status">
            {t(
              'bots.moveHome.interrupted',
              'A move from {{from}} to {{to}} needs recovery. Finish it or roll back to the original home.',
              { from: move.from, to: move.to }
            )}
          </p>
        ) : null}
        <div className="space-y-2">
          <Label htmlFor={id}>{t('bots.moveHome.folder', 'New folder name')}</Label>
          <Input
            id={id}
            autoFocus
            value={move?.to ?? folder}
            disabled={busy || !!move}
            maxLength={80}
            aria-describedby={`${id}-help`}
            aria-invalid={!isBotHomeFolderName(folder)}
            onChange={(event) => onFolderChange(event.target.value)}
          />
          <p id={`${id}-help`} className="text-xs text-muted-foreground">
            {t(
              'bots.moveHome.help',
              'Use lowercase letters, numbers, hyphens or underscores. The folder must be unused. To undo a completed move, move back to the original name.'
            )}
          </p>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => onCancel()}>
            {t('common.cancel', 'Cancel')}
          </Button>
          {move ? (
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => onSubmit(true)}
            >
              {t('bots.moveHome.rollback', 'Roll back')}
            </Button>
          ) : null}
          <Button
            type="submit"
            disabled={
              busy ||
              !bot.paused ||
              (!move && (!isBotHomeFolderName(folder) || folder === bot.folder))
            }
          >
            {busy
              ? t('bots.moveHome.working', 'Working…')
              : move?.rollback
                ? t('bots.moveHome.continueRollback', 'Continue rollback')
                : move
                  ? t('bots.moveHome.finish', 'Finish move')
                  : t('bots.moveHome.confirm', 'Move home')}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  )
}
