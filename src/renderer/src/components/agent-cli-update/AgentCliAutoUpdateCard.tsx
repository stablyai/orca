import { useState } from 'react'
import { toast } from 'sonner'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

function LatestModelVisual(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      aria-hidden="true"
      className="mx-2 mt-2 h-29 overflow-hidden rounded-lg bg-(--notice-secondary) px-4 pt-3.5 [mask-image:linear-gradient(#000_62%,transparent)]"
    >
      <div className="flex h-9 items-center gap-2 rounded-md bg-(--notice-surface) px-2.5 text-[13px] font-medium shadow-xs dark:bg-(--notice-accent)">
        <AgentIcon agent="claude" size={15} className="shrink-0" />
        <span className="min-w-0 truncate">{t('agentCliUpdate.latestModel', 'Latest model')}</span>
        <Badge className="ml-auto">{t('agentCliUpdate.newBadge', 'New')}</Badge>
      </div>
      {['w-26', 'w-20'].map((width) => (
        <div key={width} className="flex h-9 items-center gap-2 px-2.5">
          <AgentIcon agent="claude" size={15} className="shrink-0" />
          <span className={`h-1.5 rounded-full bg-(--notice-border) ${width}`} />
        </div>
      ))}
    </div>
  )
}

/** Announces that agent CLIs now update by default. It returns each launch until answered. */
export function AgentCliAutoUpdateCard({ onClose }: { onClose: () => void }): React.JSX.Element {
  const t = useTranslate()
  const prefersReducedMotion = usePrefersReducedMotion()
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'failed'>('idle')
  const saving = saveState === 'saving'
  async function answer(mode: 'auto' | 'remind'): Promise<void> {
    if (saving) {
      return
    }
    setSaveState('saving')
    try {
      const { saved } = await window.api.agentCliAutoUpdate.answerCard(mode)
      if (saved && mode === 'remind') {
        toast(t('agentCliUpdate.turnedOff', 'Auto-update is off'), {
          description: t('agentCliUpdate.turnedOffBody', 'You’ll still get update reminders.'),
          action: {
            label: t('settings.breadcrumb.settings', 'Settings'),
            onClick: () => {
              appStoreActions.openSettingsTarget({ pane: 'agents', repoId: null })
              appStoreActions.openSettingsPage()
            }
          }
        })
      }
      onClose()
    } catch {
      setSaveState('failed')
    }
  }
  const title = t('agentCliUpdate.defaultOn', 'Get the latest models sooner')
  return (
    <div className={prefersReducedMotion ? undefined : 'animate-update-card-enter'}>
      <Card
        size="notice"
        role="complementary"
        aria-label={title}
        className="relative"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            void answer('auto')
          }
        }}
      >
        <NoticeCloseButton
          label={t('agentCliUpdate.toastClose', 'Close')}
          onClick={() => void answer('auto')}
          disabled={saving}
        />
        <LatestModelVisual />
        <div className="px-4 pt-3.5 pb-4">
          <p className="text-sm font-medium">{title}</p>
          <p className="mt-1 text-xs text-(--notice-description)">
            {t(
              'agentCliUpdate.defaultOnBody',
              'Orca installs agent updates where it can, or reminds you.'
            )}
          </p>
          {saveState === 'failed' ? (
            <p role="alert" className="mt-2 text-xs text-destructive">
              {t('settings.automaticUpdates.saveFailed', 'Could not save automatic updates.')}
            </p>
          ) : null}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" disabled={saving} onClick={() => void answer('auto')}>
              {t('agentCliUpdate.gotIt', 'Got it')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              className="h-auto min-h-8 max-w-full whitespace-normal"
              disabled={saving}
              onClick={() => void answer('remind')}
            >
              {t('agentCliUpdate.turnOff', 'Turn off auto-update')}
            </Button>
          </div>
        </div>
      </Card>
    </div>
  )
}
