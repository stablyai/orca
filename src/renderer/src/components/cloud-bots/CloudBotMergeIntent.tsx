// A PR's merge, as the broker holds it (DESIGN 7.6): who asked, what it waits on, when the ask
// expires, and the actions the caller's `merge` and `operate` permissions allow.
import React from 'react'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import type { MergeIntentView } from '../../../../shared/cloud-bots/cloud-bots-merge-wire'
import { cloudBotMergeBlockerCopy, isActiveMergeIntent } from './cloud-bot-run-copy'

function sourceCopy(intent: MergeIntentView, t: Translate): string | null {
  switch (intent.source) {
    case 'standing':
      return t('cloudBots.merge.sourceStanding', 'Bot setting: merge when ready')
    case 'chat':
      return t('cloudBots.merge.sourceChat', 'Asked for in the thread')
    case 'now':
      return t('cloudBots.merge.sourceNow', 'Merge asked for now')
    case 'app':
      return t('cloudBots.merge.sourceApp', 'Asked for in Orca')
    case 'unknown':
      return null
  }
}

export function CloudBotMergeIntent({
  intent,
  canAsk,
  canCancel,
  pending,
  onMerge,
  onReverify,
  onCancel,
  now
}: {
  intent: MergeIntentView | null
  /** The PR is open and the caller holds `merge`. */
  canAsk: boolean
  /** The caller holds `operate`. */
  canCancel: boolean
  pending: boolean
  onMerge: (when: 'checks_pass' | 'now') => void
  onReverify: () => void
  onCancel: () => void
  now: number
}): React.JSX.Element | null {
  const t = useTranslate()
  const locale = useIntlLocale()
  const active = isActiveMergeIntent(intent ?? undefined)
  const askable = canAsk && (!intent || intent.state === 'disarmed' || intent.state === 'expired')
  const reverify = canAsk && intent?.state === 'head_changed'
  const cancel = canCancel && active
  const blockers = intent && active ? intent.blockers : []
  const meta = intent && active ? sourceCopy(intent, t) : null
  if (!askable && !reverify && !cancel && blockers.length === 0 && !meta) {
    return null
  }
  return (
    <div className="space-y-1 pl-6 text-xs">
      {blockers.length ? (
        <p>
          {t('cloudBots.merge.waitingOn', 'Waiting on: {{blockers}}', {
            blockers: blockers.map((blocker) => cloudBotMergeBlockerCopy(blocker, t)).join(', ')
          })}
        </p>
      ) : null}
      {meta && intent ? (
        <p className="text-muted-foreground">
          {meta}
          {intent.path === 'queue'
            ? ` · ${t('cloudBots.merge.viaQueue', 'through the merge queue')}`
            : ''}
          {' · '}
          {t('cloudBots.merge.expires', 'expires {{when}}', {
            when: formatUiRelativeTime(intent.expiresAt - now, locale)
          })}
        </p>
      ) : null}
      {askable || reverify || cancel ? (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {askable ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={pending}
                onClick={() => onMerge('checks_pass')}
              >
                {t('cloudBots.merge.whenChecksPass', 'Merge when checks pass')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={pending}
                onClick={() => onMerge('now')}
              >
                {t('cloudBots.merge.now', 'Merge now')}
              </Button>
            </>
          ) : null}
          {reverify ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={pending}
              onClick={onReverify}
            >
              {t('cloudBots.merge.reverify2', 'Re-verify and merge')}
            </Button>
          ) : null}
          {cancel ? (
            <Button type="button" variant="ghost" size="xs" disabled={pending} onClick={onCancel}>
              {t('cloudBots.merge.cancel2', 'Cancel merge')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
