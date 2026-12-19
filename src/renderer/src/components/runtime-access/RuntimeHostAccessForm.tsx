import { Loader2, Plus } from 'lucide-react'
import { useMemo, useState } from 'react'
import { parseHostAccessLink } from '../../../../shared/remote-runtime/pairing/remote-pairing-address'
import {
  isLoopbackPairingRoute,
  type LoopbackPairingRoute
} from '../../../../shared/remote-runtime/pairing/loopback-pairing-route'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { RadioGroup, RadioGroupItem } from '../ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'
import {
  translateHostAccessLinkError,
  translateRemotePairingEndpointKind
} from '@/lib/remote-pairing/remote-pairing-copy'
import { defaultServerNameForAccessLink } from '../../../../shared/remote-runtime/host-catalog/runtime-host-default-name'
import {
  RuntimeHostAccessFailureAlert,
  type RuntimeHostAccessFailure
} from './RuntimeHostAccessFailureAlert'

// Why untranslated: a literal shell command.
const HEADLESS_SERVE_COMMAND = 'orca serve --pairing-address <address>'

const NO_TAKEN_NAMES: readonly { name: string }[] = []

type RuntimeHostAccessFormProps = {
  name: string
  /** Names already in use, so the blank-name default shown matches what will be saved. */
  takenNames?: readonly { name: string }[]
  accessLink: string
  busy: boolean
  failure: RuntimeHostAccessFailure | null
  onNameChange: (value: string) => void
  onAccessLinkChange: (value: string) => void
  onCancel: () => void
  onSubmit: (loopbackRoute: LoopbackPairingRoute | undefined) => void
}

export function RuntimeHostAccessForm({
  name,
  takenNames = NO_TAKEN_NAMES,
  accessLink,
  busy,
  failure,
  onNameChange,
  onAccessLinkChange,
  onCancel,
  onSubmit
}: RuntimeHostAccessFormProps): React.JSX.Element {
  const t = useTranslate()
  const [chosenLoopbackRoute, setChosenLoopbackRoute] = useState<LoopbackPairingRoute | null>(null)
  const parsed = useMemo(() => parseHostAccessLink(accessLink), [accessLink])
  const isLoopback = parsed.ok && parsed.value.endpointKind === 'loopback'
  const loopbackRoute = isLoopback ? (chosenLoopbackRoute ?? undefined) : undefined
  const loopbackBlocked = isLoopback && loopbackRoute === undefined
  const inputError = accessLink.trim() !== '' && !parsed.ok
  const describedBy = failure
    ? 'runtime-server-verification-error'
    : inputError
      ? 'runtime-server-access-link-error'
      : loopbackBlocked
        ? 'runtime-server-loopback-error'
        : 'runtime-server-access-link-help'
  const canSubmit = parsed.ok && !loopbackBlocked && !busy
  const defaultName = defaultServerNameForAccessLink(accessLink, takenNames)

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (canSubmit) {
          onSubmit(loopbackRoute)
        }
      }}
    >
      <div className="space-y-2">
        <Label htmlFor="runtime-server-access-link">
          {t('auto.components.settings.RuntimeHostAccessForm.accessLink', 'Access link')}
        </Label>
        <Input
          id="runtime-server-access-link"
          aria-invalid={inputError || loopbackBlocked || failure !== null}
          aria-describedby={describedBy}
          value={accessLink}
          disabled={busy}
          onChange={(event) => {
            setChosenLoopbackRoute(null)
            onAccessLinkChange(event.target.value)
          }}
          placeholder={t(
            'auto.components.settings.RuntimeHostAccessForm.accessLinkPlaceholder',
            'orca://pair?code=...'
          )}
          className="min-w-0 font-mono"
          autoFocus
        />
        <p id="runtime-server-access-link-help" className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.RuntimeHostAccessForm.accessLinkHelp',
            'Orca shows the destination before connecting. Credentials stay hidden.'
          )}
        </p>
        {inputError ? (
          <p id="runtime-server-access-link-error" className="text-xs text-destructive">
            {parsed.ok ? null : translateHostAccessLinkError(parsed.kind, t)}
          </p>
        ) : null}
      </div>

      {parsed.ok ? (
        <div className="space-y-1 rounded-md border border-border/60 bg-background/60 px-3 py-2">
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
            <span>
              {t('auto.components.settings.RuntimeHostAccessForm.destination', 'Link destination')}
            </span>
            <Badge variant="outline">
              {translateRemotePairingEndpointKind(parsed.value.endpointKind, t)}
            </Badge>
          </div>
          <div className="font-mono text-sm" aria-live="polite">
            {parsed.value.displayEndpoint}
          </div>
        </div>
      ) : null}

      {loopbackBlocked && parsed.ok ? (
        <div
          id="runtime-server-loopback-error"
          role="alert"
          className="space-y-1 rounded-md border border-destructive/50 bg-destructive/5 p-3 text-sm"
        >
          <div className="font-medium text-destructive">
            {t(
              'auto.components.settings.RuntimeHostAccessForm.loopbackTitle',
              'This link points back to this device'
            )}
          </div>
          <p>
            {t(
              'auto.components.settings.RuntimeHostAccessForm.loopbackDescription',
              'It uses {{endpoint}}, which points back to the device opening the link—not the other computer that created it.',
              { endpoint: parsed.value.displayEndpoint }
            )}
          </p>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.RuntimeHostAccessForm.loopbackRecoveryRoute',
              'On the other computer, open Share this computer and create a link for Another device with its Tailscale or LAN address. If the server runs on this computer or you reach it through an SSH tunnel, choose that below.'
            )}
          </p>
        </div>
      ) : null}

      {isLoopback ? (
        <RadioGroup
          value={chosenLoopbackRoute ?? ''}
          disabled={busy}
          onValueChange={(value) =>
            setChosenLoopbackRoute(isLoopbackPairingRoute(value) ? value : null)
          }
          aria-required="true"
          aria-label={t(
            'auto.components.settings.RuntimeHostAccessForm.loopbackRouteLabel',
            'How this device reaches the server'
          )}
        >
          <label className="flex items-start gap-2 text-sm">
            <RadioGroupItem className="mt-0.5" value="this-computer" />
            <span className="space-y-0.5">
              <span className="block">
                {t(
                  'auto.components.settings.RuntimeHostAccessForm.thisComputerReach',
                  'This server runs on this computer'
                )}
              </span>
              <span className="block text-xs text-muted-foreground">
                {t(
                  'auto.components.settings.RuntimeHostAccessForm.thisComputerHelp',
                  'For example, orca serve running here as a service.'
                )}
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <RadioGroupItem className="mt-0.5" value="ssh-tunnel" />
            <span className="space-y-0.5">
              <span className="block">
                {t(
                  'auto.components.settings.RuntimeHostAccessForm.sshTunnelReach',
                  'I reach this address through an SSH tunnel'
                )}
              </span>
              <span className="block text-xs text-muted-foreground">
                {t(
                  'auto.components.settings.RuntimeHostAccessForm.sshTunnelHelp',
                  'Keep the tunnel active while using this connection.'
                )}
              </span>
            </span>
          </label>
        </RadioGroup>
      ) : null}

      <div className="space-y-2">
        <Label htmlFor="runtime-server-name">
          {t('auto.components.settings.RuntimeHostAccessForm.nameLabel', 'Name')}{' '}
          <span className="font-normal text-muted-foreground">
            {t('auto.components.settings.RuntimeHostAccessForm.optional', '(optional)')}
          </span>
        </Label>
        <Input
          id="runtime-server-name"
          value={name}
          disabled={busy}
          onChange={(event) => onNameChange(event.target.value)}
          placeholder={
            defaultName ||
            t('auto.components.settings.RuntimeHostAccessForm.namePlaceholder', 'Linux workstation')
          }
        />
      </div>

      {failure ? (
        <RuntimeHostAccessFailureAlert
          id="runtime-server-verification-error"
          failure={failure}
          endpoint={parsed.ok ? parsed.value.displayEndpoint : null}
        />
      ) : null}

      <p className="text-xs text-muted-foreground">
        {t(
          'auto.components.settings.RuntimeHostAccessForm.headlessHelpPrefix',
          'Running Orca without a window? On that computer, run'
        )}{' '}
        <code className="whitespace-nowrap rounded bg-muted px-1 py-0.5 font-mono text-2xs text-foreground">
          {HEADLESS_SERVE_COMMAND}
        </code>
      </p>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
          {t('auto.components.settings.RuntimeHostAccessForm.cancel', 'Cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={!canSubmit}>
          {busy ? <Loader2 className="animate-spin" /> : <Plus />}
          {loopbackRoute === 'ssh-tunnel'
            ? t(
                'auto.components.settings.RuntimeHostAccessForm.addServerWithTunnel',
                'Add via tunnel'
              )
            : t('auto.components.settings.RuntimeHostAccessForm.addServer', 'Add server')}
        </Button>
      </div>
    </form>
  )
}
