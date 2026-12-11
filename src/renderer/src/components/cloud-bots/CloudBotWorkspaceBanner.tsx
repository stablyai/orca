// A task's workspace while a person holds it (DESIGN 4.4.5): the bot is fenced first, then the
// taker opens it through the normal relay path. Names whose agent login the bot runs on, since a
// taker who isn't the holder works there on their own agent.
import React from 'react'
import { Loader2, SquareTerminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { BANNER_BODY_TEXT, BANNER_TONE } from '@/components/ui/banner-tone'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { RunDetail, WorkspaceView } from '../../../../shared/cloud-bots/cloud-bots-run-wire'
import type { CloudBotRunActions } from './cloud-bot-run-actions'
import { cloudBotLoginProvider } from './cloud-bot-login-provider'

export function CloudBotWorkspaceBanner({
  run,
  workspace,
  meUserId,
  actions
}: {
  run: RunDetail
  workspace: WorkspaceView
  meUserId: string | null
  actions: CloudBotRunActions
}): React.JSX.Element | null {
  const t = useTranslate()
  const task =
    run.tasks.find((entry) => entry.taskKey === workspace.taskKey)?.title ?? workspace.taskKey
  const pending = actions.pending ?? new Set<string>()
  const tone = BANNER_TONE.info
  if (workspace.takeoverState === 'none') {
    return null
  }
  const mine = workspace.writer.userId !== null && workspace.writer.userId === meUserId
  const holder = run.payer?.kind === 'agent_login' ? run.payer.holderName : undefined
  const holderIsMe = run.payer?.holderUserId !== undefined && run.payer.holderUserId === meUserId
  const frame = cn(
    'flex items-start gap-2.5 rounded-lg border px-3 py-2.5',
    tone.surface,
    tone.border
  )
  if (workspace.takeoverState === 'fencing') {
    return (
      <div role="status" className={frame}>
        <Loader2
          aria-hidden
          className={cn(
            'mt-0.5 size-4 shrink-0 animate-spin motion-reduce:animate-none',
            tone.icon
          )}
        />
        <div className={cn('min-w-0 flex-1 text-sm', BANNER_BODY_TEXT)}>
          <p className="font-medium">
            {t('cloudBots.takeover.fencingTitle', 'Taking over “{{task}}”', { task })}
          </p>
          <p className="text-xs">
            {t(
              'cloudBots.takeover.fencing',
              'Stopping the bot’s writes to this branch first. The workspace opens once it has stopped.'
            )}
          </p>
        </div>
      </div>
    )
  }
  return (
    <div className={frame}>
      <SquareTerminal aria-hidden className={cn('mt-0.5 size-4 shrink-0', tone.icon)} />
      <div className={cn('min-w-0 flex-1 space-y-0.5 text-sm', BANNER_BODY_TEXT)}>
        <p className="font-medium">
          {mine
            ? t('cloudBots.takeover.mineTitle', 'You’re working on “{{task}}”', { task })
            : t('cloudBots.takeover.otherTitle', 'A teammate took over “{{task}}”', { task })}
        </p>
        <p className="text-xs">
          {mine && holder && !holderIsMe
            ? t(
                'cloudBots.takeover.ownAgent',
                'The bot is paused for this task. {{holder}}’s {{provider}} login isn’t in this workspace; use your own agent there.',
                { holder, provider: cloudBotLoginProvider(run.payer?.agent) }
              )
            : t(
                'cloudBots.takeover.paused',
                'The bot is paused for this task until it’s handed back.'
              )}
        </p>
      </div>
      {mine ? (
        <div className="flex shrink-0 items-center gap-1.5">
          {actions.handback ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={pending.has(`handback:${workspace.taskKey}`)}
              onClick={() => actions.handback!(workspace)}
            >
              {t('cloudBots.takeover.handback', 'Hand back')}
            </Button>
          ) : null}
          {actions.openWorkspace ? (
            <Button
              type="button"
              size="xs"
              disabled={pending.has(`open:${workspace.taskKey}`)}
              onClick={() => actions.openWorkspace!(workspace)}
            >
              {t('cloudBots.takeover.open', 'Open workspace')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
