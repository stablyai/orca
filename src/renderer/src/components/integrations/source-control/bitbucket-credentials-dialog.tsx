import { useFieldError } from '@/components/ui/field-error'
import { useId } from 'react'
import { ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogDisclosure, DialogError } from '@/components/ui/dialog-parts'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { useTranslate } from '@/i18n/use-translate'
import { BitbucketApiTokenScopes } from './bitbucket-api-token-scopes'
import {
  BitbucketAuthModeToggle,
  BitbucketBaseUrlField,
  BitbucketEmailField
} from './bitbucket-credentials-fields'
import {
  useBitbucketCredentialsForm,
  type BitbucketCredentialsFormOptions
} from './use-bitbucket-credentials-form'

const API_TOKEN_DOCS_URL = 'https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/'

type BitbucketCredentialsDialogProps = Omit<
  BitbucketCredentialsFormOptions,
  'environmentManaged'
> & {
  environmentManaged?: boolean
  overlayClassName?: string
}

export function BitbucketCredentialsDialog({
  // Only environment-managed auth makes saving ineffective; remote runtimes change storage guidance, not form usability.
  environmentManaged: locked = false,
  overlayClassName,
  ...formOptions
}: BitbucketCredentialsDialogProps): React.JSX.Element {
  const { open, onOpenChange, initialBaseUrl, target } = formOptions
  const t = useTranslate()
  const apiTokenId = useId()
  const accessTokenId = useId()
  const errorId = useId()
  const form = useBitbucketCredentialsForm({ ...formOptions, environmentManaged: locked })
  const { accessToken, apiToken, attempted, connecting, email, failed } = form
  const accessError = useFieldError(attempted && !accessToken.trim())
  const emailError = useFieldError(attempted && !email.trim())
  const tokenError = useFieldError(attempted && !apiToken.trim())

  const handleOpenChange = (nextOpen: boolean): void => {
    if (!connecting) {
      onOpenChange(nextOpen)
    }
  }
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(form.isDraftDirty)

  const docsLink = (
    <button
      type="button"
      className="inline-flex items-center gap-1 rounded-sm text-xs font-normal text-muted-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => window.api.shell.openUrl(API_TOKEN_DOCS_URL)}
    >
      {t('components.settings.bitbucket.credentials.dialog.createToken', 'Create one')}
      <ExternalLink className="size-3" aria-hidden="true" />
    </button>
  )

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        size="form"
        scrollable
        busy={connecting}
        overlayClassName={overlayClassName}
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
        onKeyDown={(event) => {
          // Intercept Enter only in inputs; Cancel and documentation links retain their own actions.
          if (!(event.target instanceof HTMLInputElement)) {
            return
          }
          if (event.key === 'Enter') {
            event.preventDefault()
            void form.submit()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.settings.bitbucket.credentials.dialog.title', 'Connect Bitbucket')}
          </DialogTitle>
          {locked ? (
            <DialogDescription>
              {t(
                'components.settings.bitbucket.credentials.dialog.environmentManagedLine',
                'Set by ORCA_BITBUCKET_* environment variables. Unset them to save one here.'
              )}
            </DialogDescription>
          ) : target.kind === 'environment' ? (
            <DialogDescription>
              {t(
                'components.settings.bitbucket.credentials.dialog.savedOnSelectedServer',
                'Sent to the selected server and stored there, encrypted when it supports it.'
              )}
            </DialogDescription>
          ) : null}
        </DialogHeader>
        {locked ? null : (
          <div className="flex min-w-0 flex-col gap-3">
            <BitbucketAuthModeToggle
              authMode={form.authMode}
              disabled={connecting}
              onChange={form.changeAuthMode}
            />
            {form.isTokenMode ? (
              <div className="grid gap-1.5">
                <Label htmlFor={accessTokenId} variant="dialog-field">
                  {t(
                    'auto.components.settings.bitbucket.credentials.dialog.accessToken',
                    'Access token'
                  )}
                </Label>
                <Input
                  id={accessTokenId}
                  autoFocus
                  type="password"
                  placeholder={t(
                    'auto.components.settings.bitbucket.credentials.dialog.accessTokenPlaceholder',
                    'Repository, project, or workspace access token'
                  )}
                  aria-invalid={failed}
                  aria-describedby={failed ? errorId : undefined}
                  {...accessError.props}
                  value={accessToken}
                  onChange={(event) => form.changeAccessToken(event.target.value)}
                  disabled={connecting}
                />
                {accessError.hint}
                <p className="text-xs text-muted-foreground">
                  {t(
                    'components.settings.bitbucket.credentials.dialog.accessTokenNeeds',
                    'Needs read access to pull requests.'
                  )}
                </p>
              </div>
            ) : (
              <>
                <BitbucketEmailField
                  email={email}
                  error={emailError}
                  disabled={connecting}
                  onChange={form.changeEmail}
                />
                <div className="grid gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor={apiTokenId} variant="dialog-field">
                      {t(
                        'auto.components.settings.bitbucket.credentials.dialog.apiToken',
                        'API token'
                      )}
                    </Label>
                    {docsLink}
                  </div>
                  <Input
                    id={apiTokenId}
                    type="password"
                    placeholder={t(
                      'auto.components.settings.bitbucket.credentials.dialog.apiTokenPlaceholder',
                      'Atlassian API token'
                    )}
                    aria-invalid={failed}
                    aria-describedby={failed ? errorId : undefined}
                    {...tokenError.props}
                    value={apiToken}
                    onChange={(event) => form.changeApiToken(event.target.value)}
                    disabled={connecting}
                  />
                  {tokenError.hint}
                  <DialogDisclosure
                    label={t(
                      'components.settings.bitbucket.credentials.dialog.requiredScopes',
                      'Required scopes'
                    )}
                  >
                    <BitbucketApiTokenScopes />
                  </DialogDisclosure>
                </div>
              </>
            )}
            <BitbucketBaseUrlField
              baseUrl={form.baseUrl}
              savedBaseUrl={initialBaseUrl}
              disabled={connecting}
              onChange={form.changeBaseUrl}
            />
          </div>
        )}
        {failed && form.connectError ? (
          <DialogError id={errorId}>{form.connectError}</DialogError>
        ) : null}
        <DialogFooter>
          <DialogCancel>
            {locked
              ? t('components.settings.bitbucket.credentials.dialog.close', 'Close')
              : t('auto.components.settings.bitbucket.credentials.dialog.cancel', 'Cancel')}
          </DialogCancel>
          {locked ? null : (
            <Button size="sm" onClick={() => void form.submit()} disabled={locked || connecting}>
              {connecting
                ? t(
                    'components.settings.bitbucket.credentials.dialog.verifyingEllipsis',
                    'Verifying…'
                  )
                : t('auto.components.settings.bitbucket.credentials.dialog.connect', 'Connect')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
