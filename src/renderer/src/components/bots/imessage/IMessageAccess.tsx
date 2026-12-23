// @protected-copy: Messages permissions and account selection
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { IMessageAccess } from '../../../../../shared/connector-imessage-contract'
import { SignedInAs } from '../connector-connect-parts'
import { sentenceSeparatorAfter } from '../../../../../shared/text/sentence-joining'

export function Access({
  access,
  login,
  choose,
  allow,
  owner,
  ownerError,
  setOwner,
  busy
}: {
  access: IMessageAccess
  login: string
  choose: (value: string) => void
  allow: () => void
  owner?: string
  ownerError: string | null
  setOwner: (value: string) => void
  busy: boolean
}) {
  const t = useTranslate()
  const [opened, setOpened] = useState(false)
  const settings = t('bots.imessage.settings', 'Open Settings')
  const restartHint = t(
    'bots.imessage.restartHint',
    'If you already allowed Orca, restart it to apply the change.'
  )
  const granted = access.automation === 'allowed'
  const denied = access.automation === 'denied'
  const needsAutomation = !granted && access.automation !== 'closed'
  return (
    <>
      {(!access.readable || needsAutomation) && (
        <div className="divide-y rounded-xl border">
          {!access.readable && (
            <div className="flex items-center gap-3 p-3.5">
              <div className="flex-1">
                <p className="text-sm font-medium">{t('bots.imessage.disk', 'Full Disk Access')}</p>
                <p className="text-xs text-muted-foreground">
                  {t(
                    'bots.imessage.diskHint',
                    'This grants broad file access. Orca opens the Messages database read-only.'
                  )}
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setOpened(true)
                  void window.api.developerPermissions.openSettings({ id: 'full-disk-access' })
                }}
              >
                {settings}
              </Button>
            </div>
          )}
          {needsAutomation && (
            <div className="flex items-center gap-3 p-3.5">
              <div className="flex-1">
                <p className="text-sm font-medium">
                  {t('bots.imessage.automation', 'Messages Automation')}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t('bots.imessage.send', 'Let Orca ask Messages to send replies.')}
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  denied
                    ? void window.api.developerPermissions.openSettings({ id: 'automation' })
                    : allow()
                }
              >
                {denied ? settings : t('bots.imessage.allow', 'Allow Messages')}
              </Button>
            </div>
          )}
        </div>
      )}
      {opened && !access.readable && (
        <p className="text-xs text-muted-foreground">
          {restartHint}
          {sentenceSeparatorAfter(restartHint)}
          <Button variant="link" size="inlineText" onClick={() => void window.api.app.relaunch()}>
            {t('bots.imessage.restart', 'Restart Orca')}
          </Button>
        </p>
      )}
      {granted && !access.addresses.length && (
        <p role="status">
          {t(
            'bots.imessage.unsure',
            'Open Messages and sign in with a verified iMessage email address.'
          )}
        </p>
      )}
      {access.addresses.length > 1 && (
        <Select value={login} onValueChange={choose}>
          <SelectTrigger>
            <SelectValue placeholder={t('bots.imessage.pick', 'Choose an iMessage address')} />
          </SelectTrigger>
          <SelectContent>
            {access.addresses.map((a) => (
              <SelectItem key={a} value={a}>
                {a}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {login && <SignedInAs who={login} onNotYou={null} />}
      {login && owner !== undefined && (
        <div className="space-y-2">
          <Label htmlFor="imessage-owner">
            {t('bots.imessage.owner', 'Your iMessage phone number or email')}
          </Label>
          <Input
            id="imessage-owner"
            disabled={busy}
            placeholder={t('bots.imessage.ownerPlaceholder', '+1 415 555 0123 or maya@example.com')}
            aria-invalid={!!ownerError}
            aria-describedby={ownerError ? 'imessage-owner-error' : undefined}
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
            autoComplete="off"
          />
          {ownerError && (
            <p id="imessage-owner-error" className="text-xs text-destructive">
              {ownerError}
            </p>
          )}
        </div>
      )}
      <div className="text-xs text-muted-foreground">
        {t(
          'bots.imessage.risk',
          'Automation may put this account at risk. Allowed messages can reach your model provider.'
        )}
        <details className="mt-1">
          <summary className="cursor-pointer underline">
            {t('bots.imessage.details', 'Permissions and limits')}
          </summary>
          {t(
            'bots.imessage.limits',
            'Full Disk Access covers other files too. Messages Automation can send as you. Orca keeps the chat transcript and tracks message IDs for seven days. Only text in one direct conversation is supported.'
          )}
        </details>
      </div>
    </>
  )
}
