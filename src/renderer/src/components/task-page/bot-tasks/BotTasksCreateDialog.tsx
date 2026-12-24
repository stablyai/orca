import React, { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ChevronDown, ChevronRight, Play, Clock } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import { BOTS_ITEM_OWNER_ADD_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { BOT_ITEM_LIMITS, type BotItem } from '../../../../../shared/bots/bot-items'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { BotAvatar } from '../../bots/BotAvatar'
import { botHostTakes } from '../../bots/bot-host-capability'
import { botErrorMessage } from '../../bots/bot-presentation'
import { createBotItem } from '../../bots/items/bot-item-owner-writes'

const LAST_BOT_STORAGE_KEY = 'orca.botTasks.lastAssignedBotKey'

function readLastBotKey(): string | null {
  try {
    return window.localStorage.getItem(LAST_BOT_STORAGE_KEY)
  } catch {
    return null
  }
}

function saveLastBotKey(key: string): void {
  try {
    window.localStorage.setItem(LAST_BOT_STORAGE_KEY, key)
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

export function BotTasksCreateDialog({
  open,
  onOpenChange,
  bots,
  hostLabels,
  defaultBotKey,
  onCreated
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  bots: readonly Bot[]
  hostLabels: ReadonlyMap<ExecutionHostId, string>
  defaultBotKey?: string | null
  onCreated: (created: { bot: Bot; item: BotItem }) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [doneMeans, setDoneMeans] = useState('')
  const [showDoneMeans, setShowDoneMeans] = useState(false)
  const [startImmediately, setStartImmediately] = useState(true)
  const [selectedBotKey, setSelectedBotKey] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const localLabel = t('bots.items.thisComputer', 'This Mac')
  const groupedBots = useMemo(() => {
    const groups = new Map<ExecutionHostId, { label: string; bots: Bot[] }>()
    for (const bot of bots) {
      const existing = groups.get(bot.hostId)
      if (existing) {
        existing.bots.push(bot)
      } else {
        groups.set(bot.hostId, {
          label:
            bot.hostId === LOCAL_EXECUTION_HOST_ID
              ? (hostLabels.get(bot.hostId) ?? localLabel)
              : (hostLabels.get(bot.hostId) ?? bot.hostId),
          bots: [bot]
        })
      }
    }
    return [...groups.entries()]
  }, [bots, hostLabels, localLabel])

  const initializedRef = useRef(false)
  useEffect(() => {
    if (!open) {
      initializedRef.current = false
      return
    }
    if (initializedRef.current) {
      return
    }
    initializedRef.current = true
    setTitle('')
    setDescription('')
    setDoneMeans('')
    setShowDoneMeans(false)
    setStartImmediately(true)
    const keys = new Set(bots.map((bot) => botRefKey(bot)))
    const remembered = readLastBotKey()
    const initial =
      (defaultBotKey && keys.has(defaultBotKey) ? defaultBotKey : null) ??
      (remembered && keys.has(remembered) ? remembered : null) ??
      (bots[0] ? botRefKey(bots[0]) : '')
    setSelectedBotKey(initial)
  }, [open, bots, defaultBotKey])

  const selectedBot = useMemo(
    () => bots.find((bot) => botRefKey(bot) === selectedBotKey) ?? null,
    [bots, selectedBotKey]
  )
  const hostSupportsAdd = selectedBot
    ? botHostTakes(selectedBot, BOTS_ITEM_OWNER_ADD_CAPABILITY)
    : false
  const canSubmit = Boolean(title.trim() && selectedBot && hostSupportsAdd && !submitting)

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (!canSubmit || !selectedBot) {
      return
    }
    setSubmitting(true)
    try {
      saveLastBotKey(botRefKey(selectedBot))
      const result = await createBotItem(selectedBot, {
        title: title.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(doneMeans.trim() ? { doneMeans: doneMeans.trim() } : {}),
        status: startImmediately ? 'working' : 'planned',
        startImmediately
      })
      toast.success(
        result.item.status === 'working'
          ? result.woke
            ? t('botTasks.create.wokeToast', 'Assigned to {{bot}} and started.', {
                bot: selectedBot.name
              })
            : t('botTasks.create.workingPausedToast', 'Assigned to {{bot}} (bot is paused).', {
                bot: selectedBot.name
              })
          : t('botTasks.create.plannedToast', 'Saved as Planned for {{bot}}.', {
              bot: selectedBot.name
            })
      )
      onOpenChange(false)
      onCreated({ bot: selectedBot, item: result.item })
    } catch (error: unknown) {
      toast.error(botErrorMessage(error))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent busy={submitting} className="sm:max-w-[540px]">
        <form onSubmit={(e) => void handleSubmit(e)}>
          <DialogHeader>
            <DialogTitle>{t('botTasks.create.title', 'New bot task')}</DialogTitle>
            <DialogDescription>
              {t(
                'botTasks.create.description',
                'Create a task and assign it to any bot across your connected machines.'
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="mt-4 flex flex-col gap-3.5">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="bot-task-new-title" className="text-xs font-medium text-foreground">
                {t('botTasks.field.title', 'Title')}
              </label>
              <Input
                id="bot-task-new-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={BOT_ITEM_LIMITS.title}
                placeholder={t('botTasks.create.titlePlaceholder', 'What should the bot do?')}
                required
                autoFocus
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="bot-task-new-details" className="text-xs font-medium text-foreground">
                {t('botTasks.field.details', 'Details / instructions')}
              </label>
              <Textarea
                id="bot-task-new-details"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={BOT_ITEM_LIMITS.description}
                rows={4}
                placeholder={t(
                  'botTasks.field.detailsPlaceholder',
                  'Context, links, or instructions for the bot…'
                )}
              />
            </div>

            <div>
              <button
                type="button"
                onClick={() => setShowDoneMeans((prev) => !prev)}
                className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                {showDoneMeans ? (
                  <ChevronDown className="size-3.5" aria-hidden />
                ) : (
                  <ChevronRight className="size-3.5" aria-hidden />
                )}
                <span>{t('botTasks.create.doneMeansToggle', 'Done means (optional)')}</span>
              </button>
              {showDoneMeans ? (
                <Input
                  id="bot-task-new-done-means"
                  className="mt-1.5"
                  value={doneMeans}
                  onChange={(e) => setDoneMeans(e.target.value)}
                  maxLength={BOT_ITEM_LIMITS.doneMeans}
                  placeholder={t(
                    'botTasks.field.doneMeansPlaceholder',
                    'What needs to be true to mark this Done…'
                  )}
                />
              ) : null}
            </div>

            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-foreground">
                  {t('botTasks.create.assignTo', 'Assign to bot')}
                </label>
                <Select value={selectedBotKey} onValueChange={setSelectedBotKey}>
                  <SelectTrigger
                    className="h-9 w-full"
                    aria-label={t('botTasks.create.assignTo', 'Assign to bot')}
                  >
                    <SelectValue placeholder={t('botTasks.create.pickBot', 'Choose a bot…')} />
                  </SelectTrigger>
                  <SelectContent>
                    {groupedBots.map(([hostId, group]) => (
                      <SelectGroup key={hostId}>
                        <SelectLabel className="text-[11px] text-muted-foreground">
                          {group.label}
                        </SelectLabel>
                        {group.bots.map((bot) => (
                          <SelectItem key={botRefKey(bot)} value={botRefKey(bot)}>
                            <span className="flex items-center gap-2">
                              <BotAvatar bot={bot} className="size-4 shrink-0 rounded text-3xs" />
                              <span className="truncate">{bot.name}</span>
                              {groupedBots.length > 1 ? (
                                <span className="rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                                  {group.label}
                                </span>
                              ) : null}
                              {bot.paused ? (
                                <span className="text-[10px] text-muted-foreground">
                                  {t('bots.items.assignee.paused', 'Paused')}
                                </span>
                              ) : null}
                            </span>
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-foreground">
                  {t('botTasks.create.startMode', 'When created')}
                </span>
                <div
                  role="radiogroup"
                  aria-label={t('botTasks.create.startMode', 'When created')}
                  className="grid h-9 grid-cols-2 rounded-md border border-border bg-muted/40 p-0.5"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={startImmediately}
                    onClick={() => setStartImmediately(true)}
                    className={cn(
                      'flex items-center justify-center gap-1.5 whitespace-nowrap rounded-sm px-2 text-xs font-medium transition',
                      startImmediately
                        ? 'bg-background text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    <Play className="size-3 shrink-0" aria-hidden />
                    <span>{t('botTasks.create.startNow', 'Start immediately')}</span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!startImmediately}
                    onClick={() => setStartImmediately(false)}
                    className={cn(
                      'flex items-center justify-center gap-1.5 whitespace-nowrap rounded-sm px-2 text-xs font-medium transition',
                      !startImmediately
                        ? 'bg-background text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    <Clock className="size-3 shrink-0" aria-hidden />
                    <span>{t('botTasks.create.savePlanned', 'Save as Planned')}</span>
                  </button>
                </div>
              </div>
            </div>

            {selectedBot && !hostSupportsAdd ? (
              <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span>
                  {t(
                    'botTasks.create.hostUpdateRequired',
                    '{{bot}}’s machine needs an Orca update before you can create tasks on it directly.',
                    { bot: selectedBot.name }
                  )}
                </span>
              </div>
            ) : null}
          </div>

          <DialogFooter className="mt-5">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {submitting
                ? t('botTasks.create.creating', 'Creating…')
                : startImmediately
                  ? t('botTasks.create.submitStart', 'Create & start')
                  : t('botTasks.create.submitPlanned', 'Save as Planned')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
