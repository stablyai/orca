import { useState } from 'react'
import { KeyRound } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../ui/button'
import { Card } from '../ui/card'
import { Input } from '../ui/input'
import { SecuritySurface } from '../ui/security-surface'
import { SECRET_VERIFY_TRIES } from '../../../../shared/secret-requests/secret-request-contract'
import {
  respondToSecretRequest,
  useSecretRequests,
  type HostedSecretRequest
} from './use-secret-requests'
import { errorMessage } from '../../../../shared/errors/error-message'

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

  const edit = (next: string): void => {
    setValue(next)
    setFailure(null)
  }

  const answer = (response: Parameters<typeof respondToSecretRequest>[1]): void => {
    setBusy(true)
    setFailure(null)
    onRespond(request, response).then(
      () => setValue(''),
      (error: unknown) => {
        setBusy(false)
        setFailure(errorMessage(error))
      }
    )
  }

  const verifyTriesLeft = card.verify?.triesLeft
  const kept = card.setsVerifyValue
    ? t(
        'secretRequests.card.setsVerifyValue',
        'Sealed on this host for agents to check your answers against later. They never receive it.'
      )
    : verifyTriesLeft !== undefined
      ? t(
          'secretRequests.card.verify',
          'Only checked against the value set on this host and never handed to the agent; it learns only whether it matched. Nothing is saved; a match stays in memory until Orca restarts, only to mask it in output.'
        )
      : card.scope === 'once'
        ? t(
            'secretRequests.card.once',
            'Used for this request only, not kept as a project secret. Orca on this host holds it in memory until it restarts, only to mask it in output.'
          )
        : t(
            'secretRequests.card.keptForProject',
            "Kept sealed on this host as a secret of {{keptIn}}, replacing any {{name}} there. The project's terminals and agents get it; bot turns don't.",
            { keptIn: card.keptIn ?? '', name: card.name }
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
              {verifyTriesLeft !== undefined
                ? t('secretRequests.card.verifyTitle', 'An agent asks you to confirm {{name}}', {
                    name: card.name
                  })
                : card.setsVerifyValue
                  ? t('secretRequests.card.setTitle', 'Set {{name}} to check later', {
                      name: card.name
                    })
                  : t('secretRequests.card.title', 'An agent asks for {{name}}', {
                      name: card.name
                    })}
            </h3>
          </div>
          {card.askedFrom || hostName ? (
            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
              {card.askedFrom && hostName
                ? t('secretRequests.card.fromOnHost', 'From {{askedFrom}} on {{hostName}}', {
                    askedFrom: card.askedFrom,
                    hostName
                  })
                : card.askedFrom
                  ? t('secretRequests.card.from', 'From {{askedFrom}}', {
                      askedFrom: card.askedFrom
                    })
                  : t('secretRequests.card.onHost', 'On {{hostName}}', { hostName })}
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
            onChange={(event) => edit(event.target.value)}
            // A password field turns line breaks into spaces, which silently breaks a key or certificate.
            onPaste={(event) => {
              const text = event.clipboardData.getData('text')
              if (!/[\r\n]/.test(text)) {
                return
              }
              event.preventDefault()
              // A one-line token copied with its trailing line break is still one line.
              const oneLine = text.replace(/[\r\n]+$/, '')
              if (!/[\r\n]/.test(oneLine)) {
                const { selectionStart, selectionEnd } = event.currentTarget
                edit(
                  value.slice(0, selectionStart ?? value.length) +
                    oneLine +
                    value.slice(selectionEnd ?? value.length)
                )
              } else {
                setFailure(
                  t(
                    'secretRequests.card.multiline',
                    "The pasted value has line breaks, which this field would drop, so it wasn't pasted. Give a key or certificate on one line, such as base64-encoded."
                  )
                )
              }
            }}
          />
          {failure ? (
            <p className="text-xs text-destructive">{failure}</p>
          ) : verifyTriesLeft !== undefined && verifyTriesLeft < SECRET_VERIFY_TRIES ? (
            <p className="text-xs text-destructive">
              {t(
                'secretRequests.card.tryAgain',
                "That didn't match. Try again ({{left}} of {{total}} left).",
                {
                  left: verifyTriesLeft,
                  total: SECRET_VERIFY_TRIES
                }
              )}
            </p>
          ) : null}
          {verifyTriesLeft === undefined && !card.setsVerifyValue ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'secretRequests.card.privacy',
                "The value stays out of the agent's chat and is masked in its command output, but the agent can still use it."
              )}
            </p>
          ) : null}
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
              {verifyTriesLeft !== undefined
                ? t('secretRequests.card.check', 'Check')
                : t('secretRequests.card.provide', 'Provide')}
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
