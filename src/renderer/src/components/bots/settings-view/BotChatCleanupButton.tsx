import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { getIntlLocale } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import type { ClosedBotChat } from '../../../../../shared/rpc-contract/bots-params'

type Preview = { previewId: string; chats: ClosedBotChat[] }

export function BotChatCleanupButton({ bot, disabled }: { bot: Bot; disabled: boolean }) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [hours, setHours] = useState('24')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<Preview>()
  const [selected, setSelected] = useState<string[]>([])
  const [confirm, setConfirm] = useState(false)
  function reset() {
    setPreview(undefined)
    setSelected([])
    setConfirm(false)
  }
  async function load() {
    reset()
    setBusy(true)
    try {
      setPreview(
        await callBotRpc<Preview>(bot, 'bots.chats.cleanupPreview', {
          botId: bot.id,
          hours: Number(hours)
        })
      )
    } catch {
      toast.error(
        t(
          'bots.cleanup.unavailable',
          'Could not preview chats. Check the connection and update Orca on the bot’s host.'
        )
      )
    }
    setBusy(false)
  }
  async function remove() {
    if (!preview || !confirm || busy) {
      return
    }
    setBusy(true)
    let deleted = 0
    try {
      for (const id of selected) {
        const result = await callBotRpc<{ outcome: string }>(bot, 'bots.chats.deleteClosed', {
          botId: bot.id,
          previewId: preview.previewId,
          confirm: id
        })
        if (result.outcome === 'deleted') {
          deleted++
        }
      }
      toast(
        t('bots.cleanup.done', 'Deleted {{deleted}} chats. Skipped {{skipped}} after rechecking.', {
          deleted,
          skipped: selected.length - deleted
        })
      )
    } catch {
      toast.error(
        t(
          'bots.cleanup.failed',
          'Confirmed {{deleted}} deletions before cleanup stopped. Preview again to check the remaining chats.',
          { deleted }
        )
      )
    }
    reset()
    setBusy(false)
    setOpen(false)
  }
  return (
    <>
      <div>
        <Button variant="ghost" size="sm" disabled={disabled} onClick={() => setOpen(true)}>
          {t('bots.cleanup.open', 'Clean up chats…')}
        </Button>
      </div>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!busy) {
            reset()
            setOpen(value)
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t('bots.cleanup.title', 'Clean up chats for {{bot}}', { bot: bot.name })}
            </DialogTitle>
            <DialogDescription>
              {confirm
                ? t(
                    'bots.cleanup.warning',
                    'Permanently delete the selected Orca histories? This cannot be undone. Provider transcripts remain.'
                  )
                : t(
                    'bots.cleanup.info',
                    'Preview up to 50 closed chats, oldest first. Home chats and chats with active work are protected.'
                  )}
            </DialogDescription>
          </DialogHeader>
          {!confirm && (
            <div className="flex items-end gap-2">
              <label className="grid flex-1 gap-1 text-sm">
                {t('bots.cleanup.age', 'Inactive for more than (hours)')}
                <Input
                  type="number"
                  min={1}
                  max={876000}
                  value={hours}
                  disabled={busy}
                  onChange={(event) => {
                    reset()
                    setHours(event.target.value)
                  }}
                />
              </label>
              <Button
                variant="outline"
                disabled={busy || disabled || !/^[1-9]\d*$/.test(hours) || Number(hours) > 876000}
                onClick={() => void load()}
              >
                {t('bots.cleanup.preview', 'Preview')}
              </Button>
            </div>
          )}
          {preview && (
            <div className="scrollbar-sleek max-h-64 space-y-2 overflow-y-auto">
              {!preview.chats.length && (
                <p className="text-sm text-muted-foreground">
                  {t('bots.cleanup.empty', 'No eligible chats.')}
                </p>
              )}
              {preview.chats
                .filter((row) => !confirm || selected.includes(row.id))
                .map((row) => (
                  <label key={row.id} className="flex items-center gap-2 text-sm">
                    {!confirm && (
                      <Checkbox
                        checked={selected.includes(row.id)}
                        onCheckedChange={(checked) =>
                          setSelected((ids) =>
                            checked ? [...ids, row.id] : ids.filter((id) => id !== row.id)
                          )
                        }
                      />
                    )}
                    <span className="min-w-0">
                      <span className="block truncate">{row.title || row.id}</span>
                      <span className="block break-all text-xs text-muted-foreground">
                        {new Date(row.lastActivityAt).toLocaleString(getIntlLocale())} · {row.id}
                      </span>
                    </span>
                  </label>
                ))}
            </div>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                reset()
                setOpen(false)
              }}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button
              variant={confirm ? 'destructive' : 'default'}
              disabled={busy || disabled || !selected.length}
              onClick={() => (confirm ? void remove() : setConfirm(true))}
            >
              {confirm
                ? t('bots.cleanup.delete', 'Delete permanently')
                : t('bots.cleanup.review', 'Review selected ({{total}})', {
                    total: selected.length
                  })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
