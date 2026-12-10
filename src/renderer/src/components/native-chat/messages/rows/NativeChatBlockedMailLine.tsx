import { useState } from 'react'
import { AlertTriangle, Loader2, RotateCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

// Mail a person retried that came back refused, by fingerprint: its next copy says "Still blocked".
const retriedMail = new Set<string>()

/** Orchestration mail a chat could not start for: one line under the card, with a Retry. */
export function NativeChatBlockedMailLine({
  blockedMail
}: {
  blockedMail: { key: string; retry: () => Promise<boolean> }
}): React.JSX.Element {
  const t = useTranslate()
  const [phase, setPhase] = useState<'idle' | 'busy' | 'nothing'>('idle')
  const busy = phase === 'busy'
  const text =
    phase === 'nothing'
      ? t('components.native-chat.blockedMail.nothingToRetry', 'Nothing to retry')
      : retriedMail.has(blockedMail.key)
        ? t(
            'components.native-chat.blockedMail.stillBlocked',
            'Still blocked. Codex is open elsewhere.'
          )
        : t(
            'components.native-chat.blockedMail.notDelivered',
            'Not delivered. Codex is open elsewhere.'
          )
  const retry = (): void => {
    setPhase('busy')
    void blockedMail.retry().then((attempted) => {
      if (attempted) {
        retriedMail.add(blockedMail.key)
      }
      setPhase(attempted ? 'idle' : 'nothing')
    })
  }
  return (
    <div
      className={cn(
        'flex min-w-0 max-w-[85%] items-center gap-1.5 text-2xs',
        phase === 'nothing' ? 'text-chat-foreground-faint' : 'text-status-warning-foreground'
      )}
    >
      {phase === 'nothing' ? null : <AlertTriangle className="size-3 shrink-0" aria-hidden />}
      <span title={text} className={cn('min-w-0 truncate', busy && 'opacity-60')}>
        {text}
      </span>
      {phase === 'nothing' ? null : (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="shrink-0"
          disabled={busy}
          onClick={retry}
        >
          {busy ? (
            <Loader2 className="size-3 animate-spin" aria-hidden />
          ) : (
            <RotateCw className="size-3" aria-hidden />
          )}
          {t('common.retry', 'Retry')}
        </Button>
      )}
    </div>
  )
}
