// @protected-copy: Messages identity and owner pairing
import './imessage-setup.css'
import { useState } from 'react'
import { MessageCircle } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { canonicalPeer } from '#shared/imessage-address'
import type { Bot } from '#shared/bot-types'
import { ConnectorSetupDialog, useSetupStepAside } from '../connectors/connector-setup-surface'
import { ConnectorSetupHeader } from '../connectors/connector-connect-parts'
import { Access } from './IMessageAccess'
import { useIMessageSetup } from './use-imessage-setup'

const brand = { id: 'imessage', Icon: MessageCircle }

export default function IMessageSetupDialog({ bot, close }: { bot: Bot; close: () => void }) {
  const t = useTranslate()
  const aside = useSetupStepAside()
  const { view, host: machine, busy, error, send } = useIMessageSetup(bot)
  const host = machine.trim() || t('bots.imessage.mac', 'this Mac')
  const [mode, setMode] = useState('self')
  const [selected, choose] = useState('')
  const [owner, setOwner] = useState('')
  const [connected, setConnected] = useState('')
  const separate = mode === 'separate'
  const name = bot.name
  const done = view?.step === 'connected'
  const access = view?.step === 'access' ? view.access : null
  const login =
    access?.addresses.length === 1
      ? access.addresses[0]
      : access?.addresses.includes(selected)
        ? selected
        : ''
  const peer = canonicalPeer(owner)
  const ownerError = !peer
    ? t(
        'bots.imessage.invalidOwner',
        'Enter an email or a phone number with + and the country code.'
      )
    : access?.addresses.includes(peer)
      ? t('bots.imessage.sameOwner', 'Use a different address from the accounts on this Mac.')
      : null
  const title = done
    ? t('bots.imessage.done', '{{name}} is in iMessage', { name })
    : !view || view.step === 'claim'
      ? t('bots.imessage.title', 'Connect iMessage')
      : t('bots.imessage.access', 'Allow Messages access')
  const check = () => void send({ action: 'check' })
  const choices = [
    [
      'self',
      t('bots.imessage.personal', 'Your Apple Account'),
      t(
        'bots.imessage.selfHint',
        'Message yourself. Replies from your address start with [{{name}}].',
        { name }
      )
    ],
    [
      'separate',
      t('bots.imessage.separate', 'Separate Apple Account'),
      t(
        'bots.imessage.separateHint',
        '{{name}} replies from its own address. Needs another Mac user or Mac.',
        { name }
      )
    ]
  ]
  return (
    <ConnectorSetupDialog
      open
      onOpenChange={(v) => {
        if (!v) {
          close()
        }
      }}
      aside={aside}
      connector={brand}
      service={t('bots.imessage.name', 'iMessage')}
      botName={name}
      waiting={false}
      onInteractOutside={preventOutsideDismissWhenDirty(
        () => access !== null && separate && owner.trim() !== ''
      )}
    >
      <div data-imessage-setup="" className="-m-1 grid min-w-0 gap-5 p-1">
        <ConnectorSetupHeader
          connector={brand}
          title={title}
          intro=""
          line={t('bots.imessage.host', 'for {{name}} on {{host}}', {
            name,
            host
          })}
          done={done}
        />
        {!view && (
          <RadioGroup value={mode} onValueChange={setMode} layout="rows" aria-label={title}>
            {choices.map(([id, label, hint]) => (
              <label
                key={id}
                className="flex cursor-pointer items-start gap-[11px] px-3.5 py-[13px] hover:bg-accent/40 has-[[data-state=checked]]:bg-accent/25"
              >
                <RadioGroupItem value={id} />
                <span className="space-y-0.5">
                  <span className="block text-[13.5px] leading-[18px] font-medium">{label}</span>
                  <span className="block text-settings-detail leading-[17.5px] text-muted-foreground">
                    {hint}
                  </span>
                </span>
              </label>
            ))}
          </RadioGroup>
        )}
        {((view?.step === 'claim' && view.closed) || access?.automation === 'closed') && (
          <p role="status" className="text-sm">
            {t('bots.imessage.closed', 'Open Messages on this Mac, then return to Orca.')}
          </p>
        )}
        {access && (
          <>
            {separate && (
              <p className="text-sm">
                {t('bots.imessage.signIn', 'Sign in to Messages as {{name}} on {{host}}.', {
                  name,
                  host
                })}
              </p>
            )}
            <Access
              access={access}
              login={login}
              choose={choose}
              owner={separate ? owner : undefined}
              ownerError={owner && ownerError}
              setOwner={setOwner}
              busy={busy}
              allow={() => void send({ action: 'allow' })}
            />
          </>
        )}
        {view?.step === 'local' && (
          <p>{t('bots.imessage.local', 'Finish on {{host}}.', { host })}</p>
        )}
        {view?.step === 'in-use' && (
          <p>{t('bots.imessage.inUse', 'Already connected on this Mac.')}</p>
        )}
        {view?.step === 'missing-chat' && (
          <p>
            {t(
              'bots.imessage.missing',
              'Send yourself a message at {{login}} in Messages, then try again.',
              { login: connected }
            )}
          </p>
        )}
        {view?.step === 'claim' && (
          <div className="space-y-3 text-sm">
            <p>
              {t(
                'bots.imessage.claim',
                'Text this code from {{owner}} to {{login}} in Messages within five minutes.',
                { owner, login: connected }
              )}
            </p>
            <div className="flex items-center gap-2">
              <code className="select-text">{view.code}</code>
              <CopyTextButton text={view.code} label={t('bots.imessage.copy', 'Copy code')} />
            </div>
          </div>
        )}
        {view?.step === 'expired' && (
          <p role="alert">{t('bots.imessage.expired', 'This code is no longer valid.')}</p>
        )}
        {done && (
          <>
            {connected && (
              <p className="text-sm">
                {separate
                  ? t('bots.imessage.ready', 'Message {{login}} from {{owner}}.', {
                      login: connected,
                      owner
                    })
                  : t(
                      'bots.imessage.try',
                      'Message yourself at {{login}}. Try “How did the build go?”',
                      { login: connected }
                    )}
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              {t('bots.imessage.awake', 'Keep {{host}} awake with this login active.', { host })}
            </p>
          </>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {t(
              'bots.imessage.error',
              'Could not verify Messages on this Mac. Open Messages and try again.'
            )}
          </p>
        )}
        <DialogFooter>
          {done && !connected && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void send({ action: 'disconnect' }).then((ok) => {
                  if (ok) {
                    close()
                  }
                })
              }
            >
              {t('bots.imessage.disconnect', 'Disconnect')}
            </Button>
          )}
          <Button size="sm" variant={done ? 'default' : 'ghost'} onClick={close}>
            {done ? t('bots.imessage.finish', 'Done') : t('bots.imessage.close', 'Close')}
          </Button>
          {!view && (
            <Button size="sm" disabled={busy} onClick={check}>
              {t('bots.imessage.continue', 'Continue')}
            </Button>
          )}
          {(view?.step === 'expired' || view?.step === 'missing-chat' || (error && view)) && (
            <Button size="sm" disabled={busy} onClick={check}>
              {t('bots.imessage.retry', 'Try again')}
            </Button>
          )}
          {access && !error && (
            <Button
              size="sm"
              disabled={busy || !login || !access.readable || (separate && !!ownerError)}
              onClick={() => {
                setConnected(login)
                void send({ action: 'connect', login, ...(separate ? { owner } : {}) })
              }}
            >
              {t('bots.imessage.connect', 'Connect')}
            </Button>
          )}
        </DialogFooter>
      </div>
    </ConnectorSetupDialog>
  )
}
