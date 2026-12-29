// "Your replies post as … <Computer> ⌄", for a bot on its computer's name or waiting to switch to it: who
// a message typed there posts as in its Slack threads. The picker shows each choice as the Slack post it
// makes. A change waits on whoever set the bot's Slack up approving it in Slack.
import React, { useState } from 'react'
import { Check, ChevronDown, Laptop, Reply } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { botSlackCalls } from '@/lib/bot-connector-host-calls'
import { connectorBrowserChoices } from '@/lib/connector-page-browser-policy'
import { refreshBotSlack } from '@/lib/bot-slack-state'
import { useBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import type { Bot } from '../../../../../shared/bot-types'
import type {
  ConnectorBotSlackState,
  SlackErrorSource,
  SlackPostAs
} from '../../../../../shared/connector-bot-slack-contract'
import { ConnectorAvatar } from '@/components/ConnectorAvatar'
import { ConnectorPageBrowserPicker } from '../connectors/ConnectorPageBrowserPicker'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import { botSlackErrorMessage } from './bot-slack-copy'
import { SlackPersonPlaceholder } from './SlackPersonPlaceholder'

type Installed = Extract<ConnectorBotSlackState, { state: 'installed' }>

// Slack's own message look, small: its fixed colours, not Orca's, so the preview reads as Slack.
const SLACK_POST =
  'bg-white text-[#1d1c1d] dark:bg-[#1a1d21] dark:text-[#d1d2d3] [--slack-muted:#616061] dark:[--slack-muted:#ababad]'
const SAMPLE_TIME = new Date(2026, 0, 1, 9, 41)

/** What a choice posts under: the person's name and Slack photo, or the computer's name. */
type Poster = { name: string; avatar: React.ReactNode }

export function BotSlackPostAs({ bot, slack }: { bot: Bot; slack: Installed }): React.JSX.Element {
  const t = useTranslate()
  const hostLabel = useBotHostLabel(bot.hostId)
  const hostAccount = useBotHostOrcaAccount(bot.hostId)
  const [open, setOpen] = useState(false)
  // Picked here, before it is sent for approval.
  const [asked, setAsked] = useState<SlackPostAs | null>(null)
  const [busy, setBusy] = useState(false)
  const current = slack.postAs ?? 'person'
  const waiting = [asked, slack.postAsPending].find((choice) => choice && choice !== current)
  const calls = botSlackCalls(bot.hostId)
  const teamId = slack.teamId

  const person: Poster = {
    name:
      slack.poster?.name ||
      hostAccount?.displayName ||
      hostAccount?.email?.split('@')[0] ||
      t('bots.slack.postAs.orcaUser', 'Orca user'),
    avatar: (
      <ConnectorAvatar
        avatarUrl={slack.poster?.avatarUrl}
        name=""
        className="size-full rounded-none"
        fallback={<SlackPersonPlaceholder />}
      />
    )
  }
  const computer: Poster = {
    name: slack.computerName || hostLabel || t('bots.slack.postAs.thisComputer', 'This computer'),
    avatar: (
      <span className="flex size-full items-center justify-center bg-muted text-muted-foreground">
        <Laptop className="size-4" />
      </span>
    )
  }
  const posters: Record<SlackPostAs, Poster> = { person, computer }
  const caption = t('bots.slack.postAs.replyAs', 'Your replies post as')

  const failed = (result: SlackErrorSource): void => {
    toast.error(botSlackErrorMessage(result, hostLabel))
  }

  const requestApproval = async (postAs: SlackPostAs): Promise<string | null> => {
    const result = await calls.setPostAs({ botId: bot.id, teamId, postAs })
    if (!result.ok) {
      failed(result)
      return null
    }
    return result.value && 'authorizeUrl' in result.value ? result.value.authorizeUrl : null
  }

  const pick = async (choice: SlackPostAs): Promise<void> => {
    setOpen(false)
    if (choice === current) {
      await cancel()
    } else {
      setAsked(choice)
    }
  }

  const cancel = async (): Promise<void> => {
    setAsked(null)
    if (slack.postAsPending) {
      const result = await calls.setPostAs({ botId: bot.id, teamId, cancel: true })
      if (!result.ok) {
        failed(result)
      }
      await refreshBotSlack(bot)
    }
  }

  return (
    <div
      data-inset-row=""
      className="flex min-h-11 flex-col justify-center px-3 py-2 text-xs leading-5 text-muted-foreground"
    >
      <Popover open={open} onOpenChange={setOpen}>
        <div className="flex items-center gap-2.5">
          <span className="flex size-5.5 shrink-0 items-center justify-center">
            <Reply className="size-4" aria-hidden />
          </span>
          <span className="min-w-0 text-[13px] font-medium text-foreground [overflow-wrap:anywhere]">
            {caption}
          </span>
          {/* Only the room the caption leaves: a long name is cut before the caption wraps. */}
          <span className="flex min-w-20 flex-1 justify-end">
            <PickerName caption={caption} name={posters[current].name} />
          </span>
        </div>
        <PopoverContent align="end" className="w-72">
          <div
            role="radiogroup"
            aria-label={t('bots.slack.postAs.caption', 'In this bot’s Slack threads')}
            className="flex flex-col gap-1"
          >
            {(['person', 'computer'] as const).map((choice) => (
              <SlackPostPreview
                key={choice}
                poster={posters[choice]}
                checked={choice === (waiting ?? current)}
                onPick={() => void pick(choice)}
              />
            ))}
          </div>
        </PopoverContent>
      </Popover>
      {waiting ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-8">
          <p className="w-full">
            {slack.installerName
              ? t(
                  'bots.slack.postAs.waitingOn',
                  'Switching to {{name}} needs {{installer}} to approve in Slack.',
                  { name: posters[waiting].name, installer: slack.installerName }
                )
              : t('bots.slack.postAs.waiting', 'Switching to {{name}} needs approval in Slack.', {
                  name: posters[waiting].name
                })}
          </p>
          <ConnectorPageBrowserPicker
            key={`${teamId}:${waiting}`}
            bot={bot}
            getUrl={() => requestApproval(waiting)}
            service="Slack"
            label={t('bots.slack.postAs.approve', 'Approve in Slack')}
            choices={connectorBrowserChoices('cloud', { hostId: bot.hostId })}
            size="xs"
            className="w-auto"
            onBeforeOpen={(_destination, opening) => {
              setBusy(true)
              const finish = () => refreshBotSlack(bot).finally(() => setBusy(false))
              void opening.then(finish, finish)
            }}
          />
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => void cancel()}>
            {t('bots.slack.postAs.cancel', 'Cancel')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

/** The name at the row's end, as the picker's trigger: plain text and a small chevron. */
function PickerName({ caption, name }: { caption: string; name: string }): React.JSX.Element {
  return (
    <PopoverTrigger asChild>
      <button
        type="button"
        aria-label={`${caption} ${name}`}
        className="inline-flex min-w-0 items-center gap-1 rounded-sm text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <span className="truncate">{name}</span>
        <ChevronDown className="-mr-0.5 size-3.5 shrink-0 text-muted-foreground" />
      </button>
    </PopoverTrigger>
  )
}

/** One choice, drawn as the tiny Slack post it makes. */
function SlackPostPreview({
  poster,
  checked,
  onPick
}: {
  poster: Poster
  checked: boolean
  onPick: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const time = SAMPLE_TIME.toLocaleTimeString(i18n.language, { hour: 'numeric', minute: '2-digit' })
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onPick}
      className={cn(
        SLACK_POST,
        'relative flex w-full items-start gap-2 rounded-lg border p-2 text-left outline-none',
        'focus-visible:ring-[3px] focus-visible:ring-ring/50',
        checked ? 'border-foreground/70' : 'border-border hover:border-foreground/30'
      )}
    >
      <span className="size-8 shrink-0 overflow-hidden rounded-md">{poster.avatar}</span>
      <span className="min-w-0 flex-1 pr-5">
        <span className="flex min-w-0 items-baseline gap-1">
          <span className="truncate text-[13px] leading-[18px] font-black">
            {t('bots.slack.postAs.viaOrca', '{{name}} (via Orca)', { name: poster.name })}
          </span>
          <span className="shrink-0 rounded-sm bg-[var(--slack-muted)]/15 px-0.5 text-[9px] leading-3 font-bold text-[var(--slack-muted)]">
            {t('bots.slack.postAs.app', 'APP')}
          </span>
          <span className="shrink-0 text-[11px] text-[var(--slack-muted)]">{time}</span>
        </span>
        <span className="block text-[13px] leading-[18px]">
          {t('bots.slack.postAs.sample', 'Ship it after that')}
        </span>
      </span>
      <span
        aria-hidden
        className={cn(
          'absolute top-2 right-2 flex size-3.5 items-center justify-center rounded-full border',
          checked
            ? 'border-foreground bg-foreground text-background'
            : 'border-[var(--slack-muted)]/40'
        )}
      >
        {checked ? <Check className="size-2.5" strokeWidth={3} /> : null}
      </span>
    </button>
  )
}
