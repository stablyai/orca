import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  cancelBotHostSignIn,
  startBotHostSignIn,
  useBotHostSignIn
} from '@/lib/bot-host-orca-account'
import {
  BotHostSignInBlocked,
  type BotHostSignInFromHere
} from '@/components/bots/hosts/bot-host-sign-in-from-here'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

/** Signs the host in to Orca from here, or says why that can't start here. */
export function RelayHostSignIn({
  hostId,
  host,
  how
}: {
  hostId: ExecutionHostId
  host: string
  how: BotHostSignInFromHere
}): React.JSX.Element | null {
  const t = useTranslate()
  const signInView = useBotHostSignIn(hostId)
  return how === 'start' ? (
    <div className="space-y-2">
      {signInView.phase === 'waiting' ? (
        <div className="space-y-1.5 text-foreground">
          <p>
            {t(
              'components.settings.mobile.remote.signInWaiting',
              'Approve the sign-in in your browser. Confirmation code: {{code}}',
              { code: signInView.prompt.userCode }
            )}
          </p>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => cancelBotHostSignIn(hostId)}
          >
            {t('common.cancel', 'Cancel')}
          </Button>
        </div>
      ) : (
        <Button
          type="button"
          size="sm"
          disabled={signInView.phase === 'starting'}
          onClick={() => void startBotHostSignIn(hostId)}
        >
          {signInView.phase === 'starting' ? (
            <Loader2 className="mr-1.5 size-3.5 animate-spin" />
          ) : null}
          {t('components.settings.mobile.remote.signInHost', 'Sign {{host}} in to Orca', { host })}
        </Button>
      )}
      {signInView.phase === 'failed' && signInView.error ? <p>{signInView.error}</p> : null}
    </div>
  ) : how !== null ? (
    <div className="space-y-1 text-foreground">
      <BotHostSignInBlocked hostId={hostId} host={host} why={how} />
    </div>
  ) : null
}
