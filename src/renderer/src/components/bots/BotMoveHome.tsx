import { useState } from 'react'
import { FolderInput } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import { refreshBotHost } from '@/lib/bot-catalog'
import type { Bot } from '../../../../shared/bot-types'
import { botErrorText } from './bot-presentation'

import { BotMoveHomeDialog, type BotHomeMoveView } from './BotMoveHomeDialog'
type Move = BotHomeMoveView
type Result = { bot: Bot; move: Move | null }

export function BotMoveHome({ bot, disabled }: { bot: Bot; disabled?: boolean }) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [folder, setFolder] = useState(bot.folder)
  const [move, setMove] = useState<Move | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const request = (params: { folder?: string; rollback?: boolean } = {}) =>
    callBotRpc<Result>(bot, 'bots.moveHome', { botId: bot.id, ...params })
  const show = async () => {
    setOpen(true)
    setBusy(true)
    setError(null)
    setFolder(bot.folder)
    try {
      setMove((await request()).move)
    } catch (cause) {
      setError(botErrorText(cause))
    }
    setBusy(false)
  }
  const submit = async (rollback = false) => {
    if (busy) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      await request(rollback ? { rollback: true } : { folder: move?.to ?? folder })
      await refreshBotHost(bot.hostId)
      setOpen(false)
    } catch (cause) {
      setError(botErrorText(cause))
      try {
        setMove((await request()).move)
      } catch {
        /* Keep the original refusal visible. */
      }
    }
    setBusy(false)
  }
  return (
    <>
      <Button variant="ghost" size="sm" disabled={disabled} onClick={() => void show()}>
        <FolderInput />
        {t('bots.moveHome.open', 'Move bot home…')}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!busy) {
            setOpen(value)
          }
        }}
      >
        <BotMoveHomeDialog
          bot={bot}
          folder={folder}
          move={move}
          busy={busy}
          error={error}
          onFolderChange={setFolder}
          onCancel={() => setOpen(false)}
          onSubmit={(rollback) => void submit(rollback)}
        />
      </Dialog>
    </>
  )
}
