// Send to bot…: pick a bot for a task and, optionally, say what it should do. It starts a new chat with
// that bot; no workspace is made and the tracker is left alone.
import { Github, Gitlab } from 'lucide-react'
import React, { useMemo, useRef, useState } from 'react'
import { JiraIcon } from '@/components/icons/JiraIcon'
import { LinearIcon } from '@/components/icons/LinearIcon'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { TruncatedSidebarLabel } from '@/components/ui/truncated-sidebar-label'
import { RadioGroup, RadioGroupItemSlot } from '@/components/ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { useLiveBotHostIds } from '@/lib/bot-host-views'
import { botRefKey } from '@/lib/bot-hosts'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import {
  workspaceAttachmentLabel,
  workspaceAttachmentProviderLabel
} from '@/lib/workspace/references/worktree-attachment-editing'
import { botTaskAttachment } from '#shared/bots/bot-task-handoff'
import { BOT_TAKE_OVER_GOAL_MAX } from '#shared/bots/work/bot-take-over'
import { sortBotsBySidebarOrder } from '#shared/bots/workspaces/bot-homes'
import { BotAvatar } from '../avatars/BotAvatar'
import { BotCreateButton } from '../create/BotCreateButton'
import { useBotPurposes } from '../create/use-bot-purposes'
import {
  BotPickFilter,
  BotPickNoMatches,
  BotPickRow,
  BotPickRows,
  FILTER_FROM,
  filterByName
} from '../groups/BotPickList'
import { useBotHostLabels } from '../hosts/use-bot-host-label'
import { sendTaskToBot } from './send-task-to-bot'
import { closeSendTaskToBot, type SendTaskToBotRequest } from './send-task-to-bot-open'

const TRACKER_LOGOS = { github: Github, gitlab: Gitlab, linear: LinearIcon, jira: JiraIcon }

export function SendTaskToBotFlow({
  request
}: {
  request: SendTaskToBotRequest
}): React.JSX.Element {
  const t = useTranslate()
  const [note, setNote] = useState('')
  const [pickedKey, setPickedKey] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  // A ref, since two submits can land before `busy` renders.
  const sending = useRef(false)
  const filterRef = useRef<HTMLInputElement>(null)
  const bots = useBots()
  const purposes = useBotPurposes()
  // The catalog lists this computer first, then each server, so a computer's bots stay together.
  const hostIds = useMemo(() => [...new Set(bots.map((bot) => bot.hostId))], [bots])
  const hostLabels = useBotHostLabels(hostIds)
  const shown = filterByName(bots, query, (bot) => bot.name)
  const liveHostIds = useLiveBotHostIds(true)
  const ready = bots.filter((bot) => !bot.paused && liveHostIds.includes(bot.hostId))
  // With one bot to send to there is nothing to pick.
  const key = pickedKey ?? (ready.length === 1 ? botRefKey(ready[0]) : null)
  const picked = shown.find((bot) => botRefKey(bot) === key && ready.includes(bot)) ?? null
  const recipient =
    picked && [picked.name, hostLabels.get(picked.hostId)].filter(Boolean).join(' · ')

  const attachment = botTaskAttachment(request.task)
  const Logo = TRACKER_LOGOS[request.task.provider]

  const submit = async (): Promise<void> => {
    if (!picked || sending.current) {
      return
    }
    sending.current = true
    setBusy(true)
    setFailure(null)
    setFailure(await sendTaskToBot(request, picked, note))
    setBusy(false)
    sending.current = false
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && closeSendTaskToBot()}>
      <DialogContent className="max-w-md sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('bots.sendTask.title', 'Send to bot in a new chat')}</DialogTitle>
          <DialogDescription>
            <span className="flex min-w-0 items-start justify-center gap-2.5 text-left sm:justify-start">
              <span
                role="img"
                aria-label={workspaceAttachmentProviderLabel(attachment)}
                className="flex h-5 shrink-0 items-center text-muted-foreground"
              >
                <Logo className="size-4" />
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="break-words leading-5 text-foreground" title={request.title}>
                  {request.title}
                </span>
                <span className="text-xs leading-4 text-muted-foreground">
                  {workspaceAttachmentLabel(attachment)}
                </span>
              </span>
            </span>
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
          onKeyDown={(event) => {
            if (isScreenSubmitShortcut(event)) {
              event.preventDefault()
              event.currentTarget.requestSubmit()
            }
          }}
        >
          <div>
            {bots.length > FILTER_FROM || query !== '' ? (
              <BotPickFilter value={query} inputRef={filterRef} onChange={setQuery} />
            ) : null}
            <BotPickRows>
              <RadioGroup
                aria-label={t('bots.handToBot.pick', 'Bots')}
                value={key ?? ''}
                onValueChange={(next) => {
                  setPickedKey(next)
                  setFailure(null)
                }}
                layout="rows"
              >
                {hostIds.map((hostId) => {
                  const rows = sortBotsBySidebarOrder(shown.filter((bot) => bot.hostId === hostId))
                  const label = hostLabels.get(hostId)
                  return rows.length === 0 ? null : (
                    <React.Fragment key={hostId}>
                      {label ? (
                        <div className="px-2 pt-2 pb-1 text-xs text-muted-foreground">{label}</div>
                      ) : null}
                      {rows.map((bot) => {
                        const rowKey = botRefKey(bot)
                        const off = !ready.includes(bot)
                        return (
                          <RadioGroupItemSlot key={rowKey} value={rowKey} disabled={off}>
                            <BotPickRow
                              picture={
                                <BotAvatar bot={bot} className="size-7 rounded-lg text-sm" />
                              }
                              name={bot.name}
                              detail={purposes.get(rowKey) ?? null}
                              on={picked === bot}
                              pop={pickedKey === rowKey}
                              trailing={
                                off ? (
                                  <span className="shrink-0 text-xs text-muted-foreground">
                                    {bot.paused
                                      ? t('bots.row.paused', 'Paused')
                                      : t('bots.offline', 'Offline')}
                                  </span>
                                ) : null
                              }
                            />
                          </RadioGroupItemSlot>
                        )
                      })}
                    </React.Fragment>
                  )
                })}
              </RadioGroup>
              {shown.length === 0 && query ? (
                <BotPickNoMatches filterRef={filterRef} onChange={setQuery} />
              ) : null}
            </BotPickRows>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="send-task-to-bot-note">
              {t('bots.sendTask.note', 'What should it do?')}
              <span className="font-normal text-muted-foreground">
                {t('bots.handToBot.optional', '(optional)')}
              </span>
            </Label>
            <Input
              id="send-task-to-bot-note"
              value={note}
              maxLength={BOT_TAKE_OVER_GOAL_MAX}
              autoComplete="off"
              onChange={(event) => setNote(event.target.value)}
            />
          </div>
          {failure ? (
            <p role="alert" className="text-xs leading-[18px] text-destructive">
              {failure}
            </p>
          ) : null}
          <div className="flex items-center justify-end gap-2">
            {recipient ? (
              <TruncatedSidebarLabel
                text={recipient}
                variant="meta"
                className="mr-auto min-w-0"
                tooltipSide="top"
              />
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={closeSendTaskToBot}
            >
              <span className="text-xs">{t('common.cancel', 'Cancel')}</span>
            </Button>
            <BotCreateButton type="submit" busy={busy} disabled={!picked || busy}>
              {t('bots.sendTask.send', 'Send')}
            </BotCreateButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
