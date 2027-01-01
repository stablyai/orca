// A bot's SOUL.md editor and MEMORY.md panel, read from its home on the computer that runs it.
import { useCallback } from 'react'
import { Loader2 } from 'lucide-react'
import { readBotSoulHistory } from '@/lib/bot-catalog'
import { isBotWishGone } from '@/components/bots/wishes/use-bot-wishes'
import type { BotRef } from '@/lib/bot-hosts'
import { Button } from '@/components/ui/button'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useBotHostLabel } from '../../bots/hosts/use-bot-host-label'
import { BotMemoryHistory } from './BotMemoryHistory'
import { BotMemoryPanel } from './BotMemoryPanel'
import { BotSoulEditor } from './BotSoulEditor'
import type { BotHome } from './bot-home-files'
import { soulEditKey } from './soul-edits'
import { type BotHomeFile, useBotHomeFile } from './use-bot-home-file'

function BotHomeFileBody({
  home,
  file,
  name,
  children
}: {
  home: BotHome
  file: BotHomeFile
  name: string
  children: (file: BotHomeFile & { disk: string }) => React.ReactNode
}): React.ReactNode {
  const t = useTranslate()
  const offline = useBotHostOffline(home.bot.hostId)
  const host = useBotHostLabel(home.bot.hostId)
  if (file.disk !== null) {
    return children({ ...file, disk: file.disk })
  }
  if (file.readError && offline && host) {
    // The view already says it can't reach the host; the transport error adds nothing.
    return (
      <p className="px-1 text-xs text-muted-foreground">
        {t('bots.settingsView.unreadOffline', '{{file}} opens once {{host}} is back.', {
          file: name,
          host
        })}
      </p>
    )
  }
  if (file.readError) {
    return (
      <div role="alert" className="flex items-center gap-2 text-xs text-destructive">
        {file.readError}
        <Button variant="ghost" size="xs" onClick={() => void file.refresh()}>
          {t('settings.bots.retry', 'Retry')}
        </Button>
      </div>
    )
  }
  return (
    <div className="flex min-h-24 items-center justify-center gap-2 text-xs text-muted-foreground">
      <Loader2 className="size-4 animate-spin" />
      {t('bots.settingsView.reading', 'Reading {{file}}…', { file: name })}
    </div>
  )
}

const nothingToUndo = async (): Promise<boolean> => false

/** What approved requests changed, with who asked and who approved. */
function BotSoulHistory({
  bot: { id, hostId },
  file
}: {
  bot: BotRef
  file: BotHomeFile & { disk: string }
}) {
  const load = useCallback(
    () =>
      readBotSoulHistory({ id, hostId }).catch((error: unknown) => {
        if (isBotWishGone(error)) {
          return []
        }
        throw error
      }),
    [id, hostId]
  )
  return (
    <BotMemoryHistory
      soul
      load={load}
      undo={nothingToUndo}
      version={file.disk}
      onChanged={file.refresh}
    />
  )
}

export function BotSoulBody({
  bot,
  home,
  onOpenAsFile,
  footer
}: {
  bot: BotRef
  home: BotHome
  onOpenAsFile?: () => void
  /** Under the editor, such as Open as file. */
  footer?: React.ReactNode
}): React.ReactNode {
  const t = useTranslate()
  const soul = useBotHomeFile(home, 'SOUL.md')
  const account = useAppStoreKey('orcaProfileAuthStatus', (status) => status?.cloud?.userId ?? null)
  const editKey = soulEditKey(home, account)
  return (
    <BotHomeFileBody home={home} file={soul} name="SOUL.md">
      {(file) => (
        <>
          <BotSoulEditor
            file={file}
            key={editKey}
            editKey={editKey}
            label={t('settings.bots.soul', 'Soul')}
            onOpenAsFile={onOpenAsFile}
          />
          <BotSoulHistory bot={bot} file={file} />
          {footer}
        </>
      )}
    </BotHomeFileBody>
  )
}

export function BotMemoryBody({
  bot,
  home,
  defaultTab,
  onOpenAsFile,
  children
}: {
  bot: BotRef
  home: BotHome
  defaultTab?: 'facts' | 'history'
  onOpenAsFile?: () => void
  /** After the facts: the topic files. */
  children?: React.ReactNode
}): React.ReactNode {
  const memory = useBotHomeFile(home, 'MEMORY.md')
  return (
    <BotHomeFileBody home={home} file={memory} name="MEMORY.md">
      {(file) => (
        <BotMemoryPanel bot={bot} file={file} defaultTab={defaultTab} onOpenAsFile={onOpenAsFile}>
          {children}
        </BotMemoryPanel>
      )}
    </BotHomeFileBody>
  )
}
