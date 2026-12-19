import { useSyncExternalStore } from 'react'
import { Clock, Zap, type LucideIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import {
  closeBotFollowUpsChangeDialog,
  isBotFollowUpsChangeDialogOpen,
  subscribeBotFollowUpsChangeDialog
} from './bot-follow-ups-change-dialog-state'

function Mode({
  icon: Icon,
  title,
  tag,
  description,
  current
}: {
  icon: LucideIcon
  title: string
  tag: string
  description: string
  current: boolean
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex gap-3 rounded-lg border p-3',
        current ? 'border-transparent bg-secondary' : 'border-border'
      )}
    >
      <span
        className={cn(
          'grid size-7 shrink-0 place-items-center rounded-md border border-border bg-background',
          current ? 'text-foreground' : 'text-muted-foreground'
        )}
      >
        <Icon className="size-3.5" aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
          {title}
          <Badge variant={current ? 'default' : 'compactMuted'}>{tag}</Badge>
        </div>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>
      </div>
    </div>
  )
}

export default function BotFollowUpsChangeDialogSurface(): React.JSX.Element {
  const t = useTranslate()
  const open = useSyncExternalStore(
    subscribeBotFollowUpsChangeDialog,
    isBotFollowUpsChangeDialogOpen,
    isBotFollowUpsChangeDialogOpen
  )
  const usePrevious = (): void => {
    void appStoreActions.updateSettings({ botFollowUps: 'queue' })
    closeBotFollowUpsChangeDialog()
  }
  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && closeBotFollowUpsChangeDialog()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t('bots.followUpsChangeDialog.title', 'Messages to a busy bot')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'bots.followUpsChangeDialog.description',
              'What happens when you send a message while a bot is working.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Mode
            icon={Zap}
            current
            title={t('bots.followUpsChangeDialog.steerTitle', 'Pick up at the next step')}
            tag={t('bots.followUpsChangeDialog.steerTag', 'New default')}
            description={t(
              'bots.followUpsChangeDialog.steerDescription',
              'Faster, and corrections land sooner. The bot may change course mid-task.'
            )}
          />
          <Mode
            icon={Clock}
            current={false}
            title={t('bots.followUpsChangeDialog.queueTitle', 'Wait until done')}
            tag={t('bots.followUpsChangeDialog.queueTag', 'Previous')}
            description={t(
              'bots.followUpsChangeDialog.queueDescription',
              'Current work isn’t interrupted, but your message waits its turn.'
            )}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            'bots.followUpsChangeDialog.footnote',
            'Slack messages aren’t affected. You can change this anytime in Settings › Bots.'
          )}
        </p>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={usePrevious}>
            {t('bots.followUpsChangeDialog.usePrevious', 'Use previous')}
          </Button>
          <Button
            type="button"
            size="sm"
            autoFocus
            onClick={() => {
              void appStoreActions.updateSettings({ botFollowUps: 'steer' })
              closeBotFollowUpsChangeDialog()
            }}
          >
            {t('bots.followUpsChangeDialog.keepNew', 'Keep new default')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
