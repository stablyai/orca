import type { SshFieldError } from './add-remote-host-ssh-actions'
import { useFieldError } from '@/components/ui/field-error'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { useRef, useState } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { useTranslate } from '@/i18n/use-translate'
import {
  translateHostAccessLinkError,
  translateRemotePairingEndpointKind
} from '@/lib/remote-pairing/remote-pairing-copy'
import { cleanPastedPairingCode } from '#shared/remote-runtime/pairing/pasted-pairing-code'
import type { ParseHostAccessLinkResult } from '../../../../../../shared/remote-runtime/pairing/remote-pairing-address'
import {
  applySshHostInput,
  shouldRevealPastedJumpHost
} from '../../../ssh-host-form/pasted-ssh-command'
import type { EditingTarget } from '../../../ssh-host-form/ssh-target-draft'
import { SshHostAdvancedFields } from '../../../ssh-host-form/SshHostAdvancedFields'

export function SshHostFields({
  error,
  form,
  disabled,
  preferAdvancedOpen = false,
  configIdentityAlias = null,
  onFormChange,
  onSubmit,
  onOpenRoutingSettings,
  offerProxyConnectionReuse = false
}: {
  error: SshFieldError | null
  form: EditingTarget
  disabled: boolean
  /** When true after a config pick, expand Advanced so proxy/jump stay visible. */
  preferAdvancedOpen?: boolean
  /** Alias this form was filled from, so an empty Identity file can be explained. */
  configIdentityAlias?: string | null
  onFormChange: (updater: (prev: EditingTarget) => EditingTarget) => void
  onSubmit: () => void
  onOpenRoutingSettings?: () => void
  offerProxyConnectionReuse?: boolean
}) {
  const t = useTranslate()
  const hostError = useFieldError(error?.field === 'host' && error.message)
  const portError = useFieldError(error?.field === 'port' && error.message)
  const advanced = useRef<HTMLDivElement>(null)
  const revealAdvanced = (): void => {
    const section = advanced.current
    const form = section?.parentElement
    if (section && form) {
      form.scrollTop += section.getBoundingClientRect().top - form.getBoundingClientRect().top
    }
  }
  const [advancedOpen, setAdvancedOpen] = useState(preferAdvancedOpen)
  return (
    <form
      noValidate
      className="scrollbar-sleek -mx-1 -my-1 grid min-h-0 flex-1 grid-cols-2 content-start gap-3 overflow-y-auto p-1 @max-[22rem]/ssh:grid-cols-1"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="add-ssh-label">
          {t('auto.components.sidebar.AddRemoteHostDialog.label', 'Label')}
        </Label>
        <Input
          id="add-ssh-label"
          value={form.label}
          disabled={disabled}
          onChange={(event) => onFormChange((draft) => ({ ...draft, label: event.target.value }))}
          placeholder={t(
            'auto.components.sidebar.AddRemoteHostDialog.sshLabelPlaceholder',
            'Dev box'
          )}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="add-ssh-host">
          {t('auto.components.sidebar.AddRemoteHostDialog.sshHost', 'Host or alias')}
        </Label>
        <Input
          id="add-ssh-host"
          {...hostError.props}
          value={form.host}
          disabled={disabled}
          autoFocus
          onBlur={(event) => {
            onFormChange(applySshHostInput)
            if (shouldRevealPastedJumpHost(form, event.relatedTarget)) {
              setAdvancedOpen(true)
            }
          }}
          onChange={(event) => onFormChange((draft) => ({ ...draft, host: event.target.value }))}
          placeholder={t(
            'auto.components.sidebar.AddRemoteHostDialog.sshHostPlaceholder',
            'deploy@server:22'
          )}
        />
        {hostError.hint}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="add-ssh-username">
          {t('auto.components.sidebar.AddRemoteHostDialog.username', 'Username')}
        </Label>
        <Input
          id="add-ssh-username"
          value={form.username}
          disabled={disabled}
          onChange={(event) =>
            onFormChange((draft) => ({ ...draft, username: event.target.value }))
          }
          placeholder={t(
            'auto.components.sidebar.AddRemoteHostDialog.usernamePlaceholder',
            'deploy'
          )}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="add-ssh-port">
          {t('auto.components.sidebar.AddRemoteHostDialog.port', 'Port')}
        </Label>
        <Input
          id="add-ssh-port"
          {...portError.props}
          value={form.port}
          disabled={disabled}
          type="number"
          min={1}
          max={65535}
          onChange={(event) => onFormChange((draft) => ({ ...draft, port: event.target.value }))}
          placeholder="22"
        />
        {portError.hint}
      </div>
      <div className="col-span-full space-y-1.5">
        <Label htmlFor="add-ssh-identity-file">
          {t('auto.components.sidebar.AddRemoteHostDialog.identityFile', 'Identity file')}
        </Label>
        <Input
          id="add-ssh-identity-file"
          value={form.identityFile}
          disabled={disabled}
          onChange={(event) =>
            onFormChange((draft) => ({ ...draft, identityFile: event.target.value }))
          }
          placeholder={t(
            'auto.components.sidebar.AddRemoteHostDialog.identityFilePlaceholder',
            '~/.ssh/id_ed25519 (optional)'
          )}
        />
        {configIdentityAlias && form.identityFile.trim() === '' ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.sidebar.AddRemoteHostDialog.identityFileFromConfigHint',
              'Left empty on purpose: Orca uses every key ~/.ssh/config resolves for {{value0}}. Type a path to use just that key.',
              { value0: configIdentityAlias }
            )}
          </p>
        ) : null}
      </div>
      <div
        className="col-span-full min-w-0"
        ref={advanced}
        onAnimationEnd={(event) => {
          if (advancedOpen && event.animationName === 'collapsible-down') {
            revealAdvanced()
          }
        }}
      >
        <SshHostAdvancedFields
          open={advancedOpen}
          onOpenChange={(open) => {
            setAdvancedOpen(open)
            if (open && readPrefersReducedMotion()) {
              requestAnimationFrame(revealAdvanced)
            }
          }}
          form={form}
          disabled={disabled}
          onFormChange={onFormChange}
          onOpenRoutingSettings={onOpenRoutingSettings}
          offerProxyConnectionReuse={offerProxyConnectionReuse}
        />
      </div>
    </form>
  )
}

export function RemoteServerFields({
  attempted,
  name,
  pairingCode,
  parsedLink,
  disabled,
  onNameChange,
  onPairingCodeChange,
  allowLoopback,
  onAllowLoopbackChange,
  onSubmit
}: {
  name: string
  attempted: boolean
  pairingCode: string
  parsedLink: ParseHostAccessLinkResult
  disabled: boolean
  onNameChange: (value: string) => void
  onPairingCodeChange: (value: string) => void
  allowLoopback: boolean
  onAllowLoopbackChange: (value: boolean) => void
  onSubmit: () => void
}) {
  const t = useTranslate()
  const nameError = useFieldError(attempted && !name.trim())
  const inputError = (attempted || pairingCode.trim() !== '') && !parsedLink.ok
  const loopbackBlocked =
    parsedLink.ok && parsedLink.value.endpointKind === 'loopback' && !allowLoopback
  const pairingCodeDescriptionId = inputError
    ? 'add-server-pairing-code-error'
    : loopbackBlocked
      ? 'add-server-loopback-blocked'
      : 'add-server-pairing-code-help'
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="add-server-name">
          {t('auto.components.sidebar.AddRemoteHostDialog.nameInOrca', 'Name in Orca')}
        </Label>
        <Input
          id="add-server-name"
          {...nameError.props}
          value={name}
          disabled={disabled}
          autoFocus
          onChange={(event) => onNameChange(event.target.value)}
          placeholder={t(
            'auto.components.sidebar.AddRemoteHostDialog.serverNamePlaceholder',
            'Dev box'
          )}
        />
        {nameError.hint}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="add-server-pairing-code">
          {t('auto.components.sidebar.AddRemoteHostDialog.accessLink', 'Access link')}
        </Label>
        <Input
          id="add-server-pairing-code"
          aria-invalid={inputError || loopbackBlocked}
          aria-describedby={pairingCodeDescriptionId}
          value={pairingCode}
          disabled={disabled}
          onChange={(event) => onPairingCodeChange(cleanPastedPairingCode(event.target.value))}
          placeholder={t(
            'auto.components.sidebar.AddRemoteHostDialog.pairingCodePlaceholder',
            'orca://pair?code=...'
          )}
          className="font-mono"
        />
        <p id="add-server-pairing-code-help" className="text-xs text-muted-foreground">
          {t(
            'auto.components.sidebar.AddRemoteHostDialog.pairingHelpShareComputer',
            'Create this under Settings → Remote Orca Servers → Share this computer on the other computer.'
          )}
        </p>
        {inputError ? (
          <p id="add-server-pairing-code-error" role="alert" className="text-xs text-destructive">
            {parsedLink.ok ? null : translateHostAccessLinkError(parsedLink.kind, t)}
          </p>
        ) : null}
      </div>
      {parsedLink.ok ? (
        <div className="space-y-1 rounded-md border border-border/60 p-3">
          <div className="flex items-center gap-2 text-xs font-medium">
            {t('auto.components.sidebar.AddRemoteHostDialog.linkDestination', 'Link destination')}
            <Badge variant="outline">
              {translateRemotePairingEndpointKind(parsedLink.value.endpointKind, t)}
            </Badge>
          </div>
          <div className="font-mono text-sm wrap-anywhere">{parsedLink.value.displayEndpoint}</div>
          {parsedLink.value.endpointKind === 'loopback' ? (
            <label className="mt-2 flex items-start gap-2 text-xs">
              <Checkbox
                checked={allowLoopback}
                disabled={disabled}
                onCheckedChange={(checked) => onAllowLoopbackChange(checked === true)}
              />
              <span>
                <span className="block font-medium">
                  {t(
                    'auto.components.sidebar.AddRemoteHostDialog.sshTunnel',
                    'I am using an SSH tunnel'
                  )}
                </span>
                <span className="text-muted-foreground">
                  {t(
                    'auto.components.sidebar.AddRemoteHostDialog.sshTunnelHelp',
                    'Otherwise, this link points back to this device and cannot identify the other computer.'
                  )}
                </span>
              </span>
            </label>
          ) : null}
        </div>
      ) : null}
      {loopbackBlocked ? (
        <p id="add-server-loopback-blocked" role="alert" className="text-xs text-destructive">
          {t(
            'auto.components.sidebar.AddRemoteHostDialog.loopbackBlocked',
            'Enable the SSH tunnel override or create a new link using the other host’s Tailscale or LAN address.'
          )}
        </p>
      ) : null}
    </form>
  )
}
