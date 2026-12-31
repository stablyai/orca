import type { RefObject } from 'react'
import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import { InfisicalMachineToken } from '#shared/project/secrets/infisical-secret-schema'
import type { RpcParams } from '#shared/rpc-contract/rpc-params-catalog.generated'
import type {
  InfisicalHostAuthSelection,
  InfisicalHostAuthState,
  InfisicalMachineAuthStatus
} from '#shared/project/secrets/project-secret-types'
import { useTranslate } from '@/i18n/use-translate'
import type { useFieldError } from '../../../ui/field-error'
import { DialogError } from '../../../ui/dialog-parts'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'

export const infisicalVerificationFailures = [
  'cli-missing',
  'session-required',
  'vault-unavailable',
  'network',
  'domain-untrusted',
  'token-required',
  'token-rejected',
  'unavailable'
] as const

export type MachineAction = 'keep' | 'replace' | 'remove' | 'environment'

export function machineTokenError(
  change?: Extract<
    RpcParams<'project.verifyInfisicalAuth'>['connection'],
    { mode: 'machine' }
  >['change']
) {
  if (change?.action === 'replace' && !InfisicalMachineToken.safeParse(change.token).success) {
    return change.token ? 'token-rejected' : 'token-required'
  }
  return undefined
}

export function InfisicalMachineFields({
  status,
  action,
  domain,
  token,
  disabled,
  onAction,
  onDomain,
  onTokenEdit
}: {
  status: InfisicalMachineAuthStatus
  action: MachineAction
  domain: string
  token: RefObject<HTMLInputElement | null>
  disabled: boolean
  onAction: (action: MachineAction) => void
  onDomain: (domain: string) => void
  onTokenEdit: () => void
}) {
  const t = useTranslate()
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        {status.storedDomain
          ? t(
              'settings.project.infisical.tokenStored',
              'A machine token is saved on this host for {{domain}}.',
              { domain: status.storedDomain }
            )
          : t(
              'settings.project.infisical.tokenNotStored',
              'No machine token is saved in Orca on this host.'
            )}
      </p>
      <Label htmlFor="infisical-token-source" variant="dialog-field">
        {t('settings.project.infisical.tokenSource', 'Token source')}
      </Label>
      <Select
        value={action}
        onValueChange={(value) => {
          if (
            value === 'keep' ||
            value === 'replace' ||
            value === 'remove' ||
            value === 'environment'
          ) {
            onAction(value)
          }
        }}
        disabled={disabled}
      >
        <SelectTrigger id="infisical-token-source" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {status.storedDomain ? (
            <SelectItem value="keep">
              {t('settings.project.infisical.keepToken', 'Keep saved token')}
            </SelectItem>
          ) : null}
          <SelectItem value="replace">
            {t('settings.project.infisical.replaceToken', 'Enter an access token')}
          </SelectItem>
          <SelectItem value="environment" disabled={!status.environmentAvailable}>
            {t('settings.project.infisical.environmentToken', 'Use host environment')}
          </SelectItem>
          {status.storedDomain ? (
            <SelectItem value="remove">
              {t('settings.project.infisical.removeToken', 'Remove saved token')}
            </SelectItem>
          ) : null}
        </SelectContent>
      </Select>
      {action === 'environment' ? (
        <p className="text-xs text-muted-foreground">
          {status.environmentAvailable
            ? t(
                'settings.project.infisical.environmentTokenAvailable',
                'A host environment token is available for {{domain}}.',
                { domain: status.environmentDomain }
              )
            : t(
                'settings.project.infisical.environmentTokenMissing',
                'No machine token is available in the host environment.'
              )}
        </p>
      ) : null}
      {action === 'replace' ? (
        <>
          <Label htmlFor="infisical-instance" variant="dialog-field">
            {t('settings.project.infisical.instance', 'Instance')}
          </Label>
          <Select value={domain} onValueChange={onDomain} disabled={disabled}>
            <SelectTrigger id="infisical-instance" className="w-full">
              <SelectValue
                placeholder={t(
                  'settings.project.infisical.selectInstance',
                  'Select a trusted instance'
                )}
              />
            </SelectTrigger>
            <SelectContent>
              <SelectItem
                value={domain === 'https://us.infisical.com' ? domain : 'https://app.infisical.com'}
              >
                {t('settings.project.infisical.instanceUs', 'Cloud US')}
              </SelectItem>
              <SelectItem value="https://eu.infisical.com">
                {t('settings.project.infisical.instanceEu', 'Cloud EU')}
              </SelectItem>
              {status.trustedDomain &&
              ![
                'https://app.infisical.com',
                'https://us.infisical.com',
                'https://eu.infisical.com'
              ].includes(status.trustedDomain) ? (
                <SelectItem value={status.trustedDomain}>
                  {t('settings.project.infisical.instancePrivate', 'Self-hosted · {{domain}}', {
                    domain: status.trustedDomain
                  })}
                </SelectItem>
              ) : null}
            </SelectContent>
          </Select>
          <Label htmlFor="infisical-access-token" variant="dialog-field">
            {t('settings.project.infisical.accessToken', 'Machine access token')}
          </Label>
          <Input
            id="infisical-access-token"
            ref={token}
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            disabled={disabled || !domain}
            onChange={onTokenEdit}
          />
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.project.infisical.tokenPrivate',
              'The token is encrypted and saved only on this host.'
            )}
          </p>
        </>
      ) : null}
      {action === 'remove' ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.project.infisical.tokenRemoveHelp',
            'Saving removes the token from Orca. Secrets stop resolving until you choose another credential.'
          )}
        </p>
      ) : null}
    </div>
  )
}

export function InfisicalAuthFields({
  hostError,
  onReloadHost,
  initialAuth,
  mode,
  setMode,
  profile,
  setProfile,
  choices,
  onListProfiles,
  listingDisabled,
  managed,
  savedMachineToken,
  machineFields,
  feedback,
  canEdit,
  profileError
}: {
  hostError?: string
  onReloadHost?: () => void
  initialAuth?: InfisicalHostAuthState
  mode: InfisicalHostAuthSelection['mode']
  setMode: (mode: InfisicalHostAuthSelection['mode']) => void
  profile: string
  setProfile: (value: string) => void
  choices?: string[]
  onListProfiles: () => void
  listingDisabled: boolean
  managed: boolean
  savedMachineToken: boolean
  machineFields?: React.ReactNode
  feedback?: React.ReactNode
  canEdit: boolean
  profileError: ReturnType<typeof useFieldError>
}) {
  const t = useTranslate()
  return hostError ? (
    <div className="space-y-2">
      <DialogError>{hostError}</DialogError>
      {onReloadHost ? (
        <Button type="button" size="sm" variant="outline" onClick={onReloadHost}>
          {t('settings.project.infisical.reloadHostSettings', 'Reload settings')}
        </Button>
      ) : null}
    </div>
  ) : !initialAuth ? (
    <p role="status" className="text-xs text-muted-foreground">
      {t('settings.project.infisical.authLoading', 'Loading Infisical settings…')}
    </p>
  ) : (
    <div className="space-y-2">
      <Label htmlFor="infisical-auth-mode" variant="dialog-field">
        {t('settings.project.infisical.authMethod', 'Authentication')}
      </Label>
      <Select
        value={mode}
        onValueChange={(value) => setMode(value === 'machine' ? 'machine' : 'cli-session')}
        disabled={!canEdit}
      >
        <SelectTrigger id="infisical-auth-mode" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="cli-session">
            {t('settings.project.infisical.cliSession', 'CLI Session')}
          </SelectItem>
          <SelectItem value="machine">
            {t('settings.project.infisical.machineIdentity', 'Machine Identity')}
          </SelectItem>
        </SelectContent>
      </Select>
      {initialAuth.status === 'stale' ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.project.infisical.authChanged',
            'Infisical settings changed. Confirm authentication again on this host.'
          )}
        </p>
      ) : null}
      {mode === 'cli-session' ? (
        <>
          {savedMachineToken ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.project.infisical.inactiveMachineToken',
                'CLI Session leaves the saved machine token inactive. To use it again, select Machine Identity and choose the saved token.'
              )}
            </p>
          ) : null}
          <Label htmlFor="infisical-auth-profile" variant="dialog-field">
            {t('settings.project.infisical.cliProfile', 'CLI profile')}
          </Label>
          {managed ? (
            <div className="flex items-center gap-2">
              <Select
                value={profile}
                onValueChange={(next) => {
                  // The hidden native select can emit an empty value while its options mount.
                  if (next) {
                    setProfile(next)
                  }
                }}
                disabled={!choices?.length || !canEdit}
              >
                <SelectTrigger id="infisical-auth-profile" className="min-w-0 flex-1">
                  <SelectValue
                    placeholder={
                      listingDisabled
                        ? t('settings.project.infisical.detectingProfile', 'Detecting profile…')
                        : t('settings.project.infisical.noProfile', 'No profile detected')
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {[...new Set([profile, ...(choices ?? [])].filter(Boolean))].map((name) => (
                    <SelectItem key={name} value={name}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canEdit || listingDisabled}
                onClick={onListProfiles}
              >
                {t('settings.project.infisical.changeProfile', 'Change profile')}
              </Button>
            </div>
          ) : (
            <>
              <Input
                id="infisical-auth-profile"
                variant="code"
                value={profile}
                disabled={!canEdit}
                onChange={(event) => setProfile(event.target.value)}
                {...profileError.props}
              />
              {profileError.hint}
            </>
          )}
          {!managed ? (
            <p className="text-xs text-muted-foreground">
              <Trans
                i18n={i18n}
                i18nKey="settings.project.infisical.cliProfileHelp"
                defaults="On this host, sign in with <code>infisical login</code> and find your profile with <code>infisical profile current --plain</code>."
                components={{ code: <code className="font-mono text-foreground" /> }}
              />
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.project.infisical.cliPermissions',
              'Orca uses your profile’s permissions to read shared and imported secrets and resolve references. Other apps running under the same system account can also access this session.'
            )}
          </p>
        </>
      ) : (
        (machineFields ?? (
          <p className="text-xs text-muted-foreground">
            <Trans
              i18n={i18n}
              i18nKey="settings.project.infisical.machineHelp"
              defaults="On this host, set Orca’s <code>INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN</code> environment variable to a machine access token. Restart Orca after changing it."
              components={{ code: <code className="wrap-anywhere font-mono text-foreground" /> }}
            />
          </p>
        ))
      )}
      {feedback ?? (
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.project.infisical.authCheckHelp',
            'Link a secret and select Check to verify access.'
          )}
        </p>
      )}
    </div>
  )
}
