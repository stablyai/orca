import { useState } from 'react'
import { KeyRound } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../ui/button'
import { Card } from '../ui/card'
import { Input } from '../ui/input'
import { SecuritySurface } from '../ui/security-surface'
import {
  respondToSecretRequest,
  useSecretRequests,
  type HostedSecretRequest
} from './use-secret-requests'

export function SecretRequestCard({
  request,
  onRespond = respondToSecretRequest
}: {
  request: HostedSecretRequest
  onRespond?: typeof respondToSecretRequest
}): React.JSX.Element {
  const t = useTranslate()
  const { card, hostName } = request
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const headingId = `secret-request-${card.id}`

  const answer = (response: Parameters<typeof respondToSecretRequest>[1]): void => {
    setBusy(true)
    setFailure(null)
    onRespond(request, response).then(
      () => setValue(''),
      (error: unknown) => {
        setBusy(false)
        setFailure(error instanceof Error ? error.message : String(error))
      }
    )
  }

  const kept =
    card.scope === 'once'
      ? t('secretRequests.card.once', 'Used for this request only, then forgotten.')
      : card.scope === 'bot'
        ? t(
            'secretRequests.card.keptForBot',
            "Kept sealed on this host as a secret of {{keptIn}}'s project, granted to {{keptIn}}. The project's terminals and agents get it too.",
            { keptIn: card.keptIn ?? '' }
          )
        : t(
            'secretRequests.card.keptForProject',
            "Kept sealed on this host as a secret of {{keptIn}}, given to the project's terminals and agents.",
            { keptIn: card.keptIn ?? '' }
          )

  return (
    <SecuritySurface>
      <Card size="notice" role="complementary" aria-labelledby={headingId}>
        <form
          className="flex flex-col gap-2.5 p-3.5"
          onSubmit={(event) => {
            event.preventDefault()
            if (value && !busy) {
              answer({ decision: 'provide', value })
            }
          }}
        >
          <div className="flex items-center gap-2">
            <KeyRound className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <h3 id={headingId} className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">
              {t('secretRequests.card.title', 'An agent asks for {{name}}', { name: card.name })}
            </h3>
          </div>
          {hostName ? (
            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
              {t('secretRequests.card.onHost', 'On {{hostName}}', { hostName })}
            </p>
          ) : null}
          <p className="text-sm [overflow-wrap:anywhere]">{card.why}</p>
          <p className="text-xs text-muted-foreground">{kept}</p>
          <Input
            type="password"
            autoComplete="off"
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            spellCheck={false}
            aria-label={t('secretRequests.card.valueLabel', 'Value for {{name}}', {
              name: card.name
            })}
            aria-invalid={failure !== null}
            placeholder={card.name}
            value={value}
            disabled={busy}
            onChange={(event) => setValue(event.target.value)}
          />
          {failure ? <p className="text-xs text-destructive">{failure}</p> : null}
          <p className="text-xs text-muted-foreground">
            {t(
              'secretRequests.card.privacy',
              "The value stays out of the agent's chat and is masked in its command output, but the agent can still use it."
            )}
          </p>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setValue('')
                answer({ decision: 'decline' })
              }}
            >
              {t('secretRequests.card.decline', 'Decline')}
            </Button>
            <Button type="submit" size="sm" disabled={busy || value.length === 0}>
              {t('secretRequests.card.provide', 'Provide')}
            </Button>
          </div>
        </form>
      </Card>
    </SecuritySurface>
  )
}

/** One card per open request, oldest first, in the bottom-right notification stack. */
export function SecretRequestCards(): React.JSX.Element | null {
  const requests = useSecretRequests()
  if (requests.length === 0) {
    return null
  }
  return (
    <>
      {requests.map((request) => (
        <SecretRequestCard
          key={`${request.target.kind === 'local' ? 'local' : request.target.environmentId}:${request.card.id}`}
          request={request}
        />
      ))}
    </>
  )
}
