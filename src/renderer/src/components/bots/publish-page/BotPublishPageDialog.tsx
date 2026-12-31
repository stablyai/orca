// Publish page…: what a bot's public page shows, the page itself, and its link.
import { useId, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  readBotPageChoices,
  saveBotPageChoices,
  type BotPageChoices
} from '@/lib/bots/publish-page/bot-page-choices'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import type { Bot } from '#shared/bot-types'
import { ArtifactPublishPanel } from '../../artifacts/ArtifactPublishPanel'
import { ArtifactPublishPreparationError } from '../../artifacts/artifact-publish-flow'
import {
  useArtifactPublishing,
  type ArtifactPublishing
} from '../../artifacts/use-artifact-publishing'
import { useBotPage, type BotPage, type BotPagePart } from './use-bot-page'

/** One link per bot and host. Files' keys are paths or start with their own surface's name. */
function botPageSourceKey(bot: Bot): string {
  return JSON.stringify(['bot-page', bot.hostId, bot.id])
}

type Choice = { id: keyof BotPageChoices; label: string }

function shownChoices(t: Translate): Choice[] {
  return [
    { id: 'name', label: t('bots.publishPage.name', 'Name') },
    { id: 'avatar', label: t('bots.publishPage.picture', 'Picture') },
    { id: 'purpose', label: t('bots.publishPage.purpose', 'Purpose') },
    { id: 'counts', label: t('bots.publishPage.counts', 'Item counts') },
    { id: 'madeAt', label: t('bots.publishPage.time', 'Time the page was made') }
  ]
}

function sensitiveChoices(t: Translate): Choice[] {
  return [
    { id: 'itemTitles', label: t('bots.publishPage.itemTitlesChoice', 'Open item titles') },
    { id: 'automations', label: t('bots.publishPage.automationsChoice', 'Automation names') },
    { id: 'services', label: t('bots.publishPage.services', 'Connected services') }
  ]
}

function failedText(part: BotPagePart, t: Translate): string {
  switch (part) {
    case 'purpose':
      return t('bots.publishPage.purposeFailed', "Couldn't read the bot's purpose.")
    case 'items':
      return t('bots.publishPage.itemsFailed', "Couldn't read the bot's items.")
    case 'automations':
      return t('bots.publishPage.automationsFailed', "Couldn't read the bot's automations.")
    case 'services':
      return t('bots.publishPage.servicesFailed', "Couldn't read the bot's connected services.")
  }
}

export function BotPublishPageDialog({
  bot,
  onClose
}: {
  bot: Bot
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [choices, setChoices] = useState(() => readBotPageChoices(bot))
  const { page, refresh } = useBotPage(bot, choices)
  const sourceKey = botPageSourceKey(bot)
  const publishing = useArtifactPublishing({
    sourceKey,
    // The very string the preview shows.
    createRequest: async () => {
      if (page.kind !== 'ready') {
        throw new ArtifactPublishPreparationError('empty')
      }
      return {
        sourceKey,
        content: page.html,
        contentType: 'text/html',
        fileName: 'bot-page.html',
        title: page.title
      }
    },
    open: true,
    disabled: page.kind !== 'ready'
  })
  const choose = (id: keyof BotPageChoices, on: boolean): void => {
    const next = { ...choices, [id]: on }
    setChoices(next)
    saveBotPageChoices(bot, next)
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="review"
        showCloseButton
        busy={publishing.busy}
        className="h-[min(40rem,calc(100dvh-3rem))] sm:max-w-[820px]"
      >
        <DialogHeader>
          <DialogTitle>
            {t('bots.publishPage.title', 'Publish a page for {{name}}', { name: bot.name })}
          </DialogTitle>
          <DialogDescription>
            {t(
              'bots.publishPage.description',
              'Anyone with the link can view the page. Nothing is uploaded until you publish.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="scrollbar-sleek grid min-h-0 flex-1 gap-4 overflow-y-auto sm:grid-cols-[16rem_minmax(0,1fr)] sm:overflow-hidden">
          <div className="scrollbar-sleek flex min-h-0 flex-col gap-4 sm:overflow-y-auto">
            <ChoiceGroup
              title={t('bots.publishPage.shows', 'The page shows')}
              choices={shownChoices(t)}
              picked={choices}
              disabled={publishing.busy}
              onChoose={choose}
            />
            <ChoiceGroup
              title={t('bots.publishPage.more', 'You can also show')}
              note={t('bots.publishPage.moreNote', 'Anyone with the link can see these.')}
              choices={sensitiveChoices(t)}
              picked={choices}
              disabled={publishing.busy}
              onChoose={choose}
            />
            <div className="mt-auto space-y-3 border-t border-border/60 pt-4">
              <ArtifactPublishPanel
                publishing={publishing}
                onLeave={onClose}
                ready={page.kind === 'ready'}
                publishLabel={t('bots.publishPage.publish', 'Publish')}
                updateLabel={t('bots.publishPage.update', 'Update page')}
              />
              {publishing.publishedLink ? (
                <StopPublishing bot={bot} publishing={publishing} />
              ) : null}
            </div>
          </div>
          <PagePreview
            bot={bot}
            page={page}
            refreshDisabled={publishing.busy || page.kind === 'loading'}
            onRefresh={refresh}
          />
        </div>
      </DialogContent>
    </Dialog>
  )
}

function ChoiceGroup({
  title,
  note,
  choices,
  picked,
  disabled,
  onChoose
}: {
  title: string
  note?: string
  choices: readonly Choice[]
  picked: BotPageChoices
  disabled: boolean
  onChoose: (id: keyof BotPageChoices, on: boolean) => void
}): React.JSX.Element {
  const id = useId()
  return (
    <div role="group" aria-labelledby={`${id}-title`} className="space-y-2">
      <div className="space-y-0.5">
        <h3 id={`${id}-title`} className="text-xs font-medium text-muted-foreground">
          {title}
        </h3>
        {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
      </div>
      {choices.map((choice) => (
        <div key={choice.id} className="flex items-center gap-2">
          <Checkbox
            id={`${id}-${choice.id}`}
            checked={picked[choice.id]}
            disabled={disabled}
            onCheckedChange={(checked) => onChoose(choice.id, checked === true)}
          />
          <Label htmlFor={`${id}-${choice.id}`} variant="dialog">
            {choice.label}
          </Label>
        </div>
      ))}
    </div>
  )
}

function StopPublishing({
  bot,
  publishing
}: {
  bot: Bot
  publishing: ArtifactPublishing
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const [failed, setFailed] = useState(false)
  const label = t('bots.publishPage.stop', 'Stop publishing')
  const stop = async (): Promise<void> => {
    const confirmed = await confirm({
      title: t('bots.publishPage.stopTitle', 'Stop publishing the page for {{name}}?', {
        name: bot.name
      }),
      description: t('bots.publishPage.stopDescription', 'The link stops working for everyone.'),
      confirmLabel: label,
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return
    }
    setFailed(false)
    if (await publishing.unpublish()) {
      toast.success(t('bots.publishPage.stopped', 'Page is no longer published'))
    } else {
      setFailed(true)
    }
  }
  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="ghost-destructive"
        size="sm"
        className="w-full"
        disabled={publishing.busy}
        onClick={() => void stop()}
      >
        {publishing.unpublishing ? <Loader2 className="animate-spin" /> : null}
        {label}
      </Button>
      {failed ? (
        <p role="alert" className="text-xs text-destructive">
          {t(
            'bots.publishPage.stopFailed',
            "Couldn't stop publishing. The link may still work. Try again."
          )}
        </p>
      ) : null}
    </div>
  )
}

function PagePreview({
  bot,
  page,
  refreshDisabled,
  onRefresh
}: {
  bot: Bot
  page: BotPage
  refreshDisabled: boolean
  onRefresh: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const refreshLabel = t('bots.publishPage.refresh', 'Refresh preview')
  return (
    <div className="flex min-h-80 min-w-0 flex-col gap-2 sm:min-h-0">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-medium text-muted-foreground">
          {t('bots.publishPage.preview', 'Preview')}
        </h3>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={refreshLabel}
              disabled={refreshDisabled}
              onClick={onRefresh}
            >
              <RefreshCw />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {refreshLabel}
          </TooltipContent>
        </Tooltip>
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          'bots.publishPage.asWritten',
          'Purposes, titles and automation names appear exactly as written, so check them for names, paths or links before publishing.'
        )}
      </p>
      <div className="flex min-h-0 flex-1 overflow-hidden rounded-md border border-border bg-background">
        {page.kind === 'ready' ? (
          <iframe
            title={t('bots.publishPage.previewFrame', 'Page preview')}
            // SECURITY: never add allow-scripts or allow-same-origin; the page holds the bot's own texts.
            sandbox=""
            referrerPolicy="no-referrer"
            srcDoc={page.html}
            className="min-h-0 w-full flex-1 border-0"
          />
        ) : (
          <div
            role="status"
            className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-xs text-muted-foreground"
          >
            <PreviewNotice bot={bot} page={page} onRetry={onRefresh} />
          </div>
        )}
      </div>
    </div>
  )
}

function PreviewNotice({
  bot,
  page,
  onRetry
}: {
  bot: Bot
  page: Exclude<BotPage, { kind: 'ready' }>
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  switch (page.kind) {
    case 'loading':
      return (
        <>
          <Loader2 className="size-4 animate-spin" />
          {t('bots.publishPage.loading', 'Making the preview…')}
        </>
      )
    case 'empty':
      return <p>{t('bots.publishPage.empty', 'Choose at least one thing to show.')}</p>
    case 'offline':
      return (
        <p>
          {t(
            'bots.publishPage.offline',
            "The computer {{name}} runs on is offline, so its page can't be made now.",
            { name: bot.name }
          )}
        </p>
      )
    case 'failed':
      return (
        <>
          <div className="space-y-1">
            {page.parts.map((part) => (
              <p key={part} className="text-destructive">
                {failedText(part, t)}
              </p>
            ))}
            <p>{t('bots.publishPage.failedHint', 'Try again, or leave it off the page.')}</p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            {t('bots.items.retry', 'Retry')}
          </Button>
        </>
      )
  }
}
