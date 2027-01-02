// @protected-copy: drawn inside the security-surface setup dialog
import React, { useEffect, useRef, useState } from 'react'
import { Download, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { saveNativeChatAttachment } from '@/components/native-chat/media/files/native-chat-attachment-save'
import { Button } from '@/components/ui/button'
import { DialogDisclosure } from '@/components/ui/dialog-parts'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { botTeamsCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotTeams } from '@/lib/bots/connectors/bot-teams-state'
import type { Bot } from '#shared/bot-types'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import { botTeamsErrorMessage } from './bot-teams-copy'

/** A long link as the message shows it; what is copied has all of it. */
const shortLink = (url: string): string => `${new URL(url).origin}/…`

/** What the person sends their admin, since Microsoft tells an admin nothing. */
export function TeamsAdminMessage({
  text,
  link
}: {
  text: (link: string) => string
  link?: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="space-y-1.5 rounded-lg border border-border bg-background p-3">
      <div className="flex h-5 items-center justify-between gap-2">
        <h3 className="text-xs font-medium">
          {t('bots.teams.admin.message', 'Message for your admin')}
        </h3>
        <CopyTextButton
          text={text(link ?? '')}
          label={t('bots.teams.admin.copy', 'Copy message')}
        />
      </div>
      <p className="text-xs leading-5 whitespace-pre-line text-muted-foreground [overflow-wrap:anywhere]">
        {text(link ? shortLink(link) : '')}
      </p>
    </section>
  )
}

/** Asks the admin to allow Orca for the company, at Microsoft's `link`. */
export function TeamsConsentMessage({
  name,
  link
}: {
  name: string
  link: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <TeamsAdminMessage
      link={link}
      text={(shown) =>
        t(
          'bots.teams.consent.message',
          'Orca is an app for AI assistants. I’d like mine, {{name}}, in our Teams.\nPlease allow Orca once for our company: {{link}}\nOrca can then set up assistants for approval, but not read messages.',
          { name, link: shown }
        )
      }
    />
  )
}

export function TeamsProgressLine({
  muted = false,
  children
}: {
  muted?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <p
      role="status"
      data-muted={muted}
      className="flex items-center gap-2 text-sm data-[muted=true]:text-muted-foreground"
    >
      <Loader2 className="size-4 shrink-0 animate-spin" />
      {children}
    </p>
  )
}

/** What stopped, what to do about it, and the code under Details. */
export function TeamsProblem({
  headline,
  next,
  code
}: {
  headline: string
  next: string
  code?: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <div className="space-y-1">
        <p role="alert" className="text-sm text-destructive">
          {headline}
        </p>
        <p className="text-sm text-muted-foreground">{next}</p>
      </div>
      {code ? (
        <DialogDisclosure label={t('bots.teams.setup.details', 'Details')} variant="code">
          <p className="break-all select-text">{code}</p>
        </DialogDisclosure>
      ) : null}
    </>
  )
}

/** Saves the file, or says why it couldn't; closed meanwhile (`gone`), it does neither. */
async function saveTeamsFile(
  bot: Bot,
  companyId: string,
  hostName: string | null,
  gone: () => boolean
): Promise<string | null> {
  try {
    const file = await botTeamsCalls(bot.hostId).file({ botId: bot.id, companyId })
    if (gone()) {
      return null
    }
    if (!file.ok) {
      // It may have left the company or gone on: then the next screen says so instead.
      await refreshBotTeams(bot)
      return gone() ? null : botTeamsErrorMessage(file.error, hostName)
    }
    await saveNativeChatAttachment(`${bot.name}.zip`, [file.value.zip])
    return null
  } catch {
    return gone()
      ? null
      : translate('bots.teams.file.failed', 'The file couldn’t be saved. Try again.')
  }
}

/** Saves the app's file for the company's Teams admin, as it is at this moment. */
export function TeamsSaveFileButton({
  bot,
  companyId
}: {
  bot: Bot
  companyId: string
}): React.JSX.Element {
  const t = useTranslate()
  const hostName = useBotHostLabel(bot.hostId)
  const [saving, setSaving] = useState(false)
  const gone = useRef(false)
  useEffect(() => {
    gone.current = false
    return () => void (gone.current = true)
  }, [])
  const save = async (): Promise<void> => {
    setSaving(true)
    const problem = await saveTeamsFile(bot, companyId, hostName, () => gone.current)
    setSaving(false)
    if (problem) {
      toast.error(problem)
    }
  }
  return (
    <Button disabled={saving} onClick={() => void save()}>
      {saving ? <Loader2 className="animate-spin" /> : <Download />}
      {t('bots.teams.file.save', 'Save file')}
    </Button>
  )
}
