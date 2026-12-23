import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import { jiraCredentialStorageCopy } from './jira-credential-storage-copy'
import {
  taskProviderErrorMessage,
  taskProviderErrorText
} from '@/lib/work-items/task-provider-error-copy'
import { useId, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useMountedRef } from '@/hooks/useMountedRef'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/class-names'
import {
  getProviderRuntimeContextKey,
  isEnvironmentRuntimeContextKey
} from '@/runtime/hosts/observations/provider-runtime-context'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { useTranslate } from '@/i18n/use-translate'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { JiraOAuthPicker, useJiraOAuthPicker } from './jira-oauth-picker'
import {
  JiraConnectModes,
  type JiraInstanceType,
  type ServerAuthMethod
} from './jira-connect-modes'
import { JiraCredentialHelp, JiraSiteUrlField } from './jira-connect-fields'
import type { JiraConnectArgs } from '../../../../../shared/jira/jira-types'
import type { JiraConnectResult } from '@/runtime/jira/runtime-jira-client'
import { appStoreActions } from '@/store/actions'

/** An explicitly picked host that takes the credentials, in place of the default host. */
export type JiraConnectDialogHost = {
  label: string
  remote: boolean
  supportsScopedTokens: boolean
  supportsOAuth?: boolean
  connect: (args: JiraConnectArgs) => Promise<JiraConnectResult>
}

type JiraConnectDialogProps = {
  host?: JiraConnectDialogHost
  open: boolean
  onOpenChange: (open: boolean) => void
  onConnected?: () => void
  overlayClassName?: string
  contentClassName?: string
}

type ConnectState = 'idle' | 'connecting' | 'error'
export function JiraConnectDialog({
  host,
  open,
  onOpenChange,
  onConnected,
  overlayClassName,
  contentClassName
}: JiraConnectDialogProps): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const hostSupportsScopedTokens = useAppStoreKey(
    'jiraStatus',
    (jiraStatus) => jiraStatus?.supportsScopedTokens === true
  )
  const localSupportsOAuth = useAppStoreKey('jiraStatus', (status) => status.supportsOAuth === true)
  const jiraStatusContextKey = useAppStoreKey('jiraStatusContextKey')
  const providerRuntimeContextKey = getProviderRuntimeContextKey(settings)
  const remoteRuntime = isEnvironmentRuntimeContextKey(providerRuntimeContextKey)
  const supportsScopedTokens = host
    ? host.supportsScopedTokens
    : !remoteRuntime ||
      (jiraStatusContextKey === providerRuntimeContextKey && hostSupportsScopedTokens)
  const mountedRef = useMountedRef()
  const emailId = useId()
  const tokenId = useId()
  const errorId = useId()

  const [instanceType, setInstanceType] = useState<JiraInstanceType>('cloud')
  const [serverAuthMethod, setServerAuthMethod] = useState<ServerAuthMethod>('pat')
  const [siteUrl, setSiteUrl] = useState('')
  const [email, setEmail] = useState('')
  const [apiToken, setApiToken] = useState('')
  const [connectState, setConnectState] = useState<ConnectState>('idle')
  const [showTokenForm, setShowTokenForm] = useState(false)
  const [connectError, setConnectError] = useState<string | null>(null)

  // Clear secrets, modes and errors before paint on each open so prior credentials cannot flash or persist.
  const [prevOpen, setPrevOpen] = useState(open)
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (open) {
      setShowTokenForm(false)
      setInstanceType('cloud')
      setServerAuthMethod('pat')
      setSiteUrl('')
      setEmail('')
      setApiToken('')
      setConnectState('idle')
      setConnectError(null)
    }
  }

  const isServer = instanceType === 'server'
  const showOAuth =
    !isWebClientLocation() &&
    !isServer &&
    settings?.experimentalJiraOAuth &&
    (host
      ? !host.remote && host.supportsOAuth
      : !remoteRuntime &&
        localSupportsOAuth &&
        jiraStatusContextKey === providerRuntimeContextKey) &&
    Boolean(window.api.jira.oauthStart && window.api.jira.oauthFinish)
  const usingOAuth = showOAuth && !showTokenForm
  const oauth = useJiraOAuthPicker(open, () => {
    onOpenChange(false)
    onConnected?.()
  })
  const connecting = connectState === 'connecting' || oauth.busy

  const isServerBasic = isServer && serverAuthMethod === 'basic'
  const needsIdentity = !isServer || isServerBasic
  const requiresIdentity = isServerBasic || (!isServer && !supportsScopedTokens)
  const [attempted, setAttempted] = useSubmitAttempt(open)
  const siteError = useFieldError(attempted && !siteUrl.trim())
  const identityError = useFieldError(attempted && requiresIdentity && !email.trim())
  const tokenError = useFieldError(attempted && !apiToken.trim())
  const credentialStorageCopy = host?.remote
    ? t('taskProviders.jira.hostTokenStorage', 'This token is stored on {{host}}.', {
        host: host.label
      })
    : jiraCredentialStorageCopy(!host && remoteRuntime, t)

  const clearErrorOnEdit = (): void => {
    setConnectState('idle')
    setConnectError(null)
  }

  const clearCredentialsOnModeSwitch = (): void => {
    setEmail('')
    setApiToken('')
    clearErrorOnEdit()
  }

  const handleOpenChange = (nextOpen: boolean): void => {
    if (connectState !== 'connecting') {
      onOpenChange(nextOpen)
    }
  }

  const isDraftDirty = (): boolean => siteUrl !== '' || email !== '' || apiToken !== ''
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(isDraftDirty)

  const handleConnect = async (): Promise<void> => {
    setAttempted(true)
    if (!siteUrl.trim() || (requiresIdentity && !email.trim()) || !apiToken.trim() || connecting) {
      return
    }
    setConnectState('connecting')
    setConnectError(null)
    try {
      const args: JiraConnectArgs = {
        siteUrl: siteUrl.trim(),
        // PAT auth must not inherit a stale identity used to key or label the stored site.
        email: needsIdentity ? email.trim() : '',
        apiToken: apiToken.trim(),
        authType: instanceType
      }
      const result = await (host ? host.connect(args) : appStoreActions.connectJira(args))
      if (!mountedRef.current) {
        return
      }
      if (result.ok) {
        setSiteUrl('')
        setEmail('')
        setApiToken('')
        setInstanceType('cloud')
        setServerAuthMethod('pat')
        setConnectState('idle')
        onOpenChange(false)
        onConnected?.()
        return
      }
      setConnectState('error')
      setConnectError(taskProviderErrorMessage(result))
    } catch (error) {
      if (mountedRef.current) {
        setConnectState('error')
        setConnectError(
          error instanceof Error
            ? taskProviderErrorText(error.message)
            : t('taskProviders.jira.connectionFailed', 'Connection failed')
        )
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        overlayClassName={overlayClassName}
        className={cn('sm:max-w-md', contentClassName)}
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
      >
        <DialogHeader className="gap-3">
          <DialogTitle className="leading-tight">
            {t('auto.components.jira.connect.dialog.8388bdea2b', 'Connect Jira site')}
          </DialogTitle>
          <DialogDescription>
            {usingOAuth
              ? t(
                  'jira.oauth.connect.description',
                  'Connect Jira Cloud with your Atlassian account.'
                )
              : !isServer
                ? supportsScopedTokens
                  ? t(
                      'jira.connect.scopedDescription',
                      'Use a Jira Cloud site URL and API token to browse issues. Scoped tokens can omit the email.'
                    )
                  : t(
                      'auto.components.jira.connect.dialog.d785c42b8b',
                      'Use a Jira Cloud site URL, Atlassian email, and API token to browse issues.'
                    )
                : isServerBasic
                  ? t(
                      'auto.components.jira.connect.dialog.1d947a07ab',
                      'Use a self-hosted Jira base URL, username, and password to browse issues.'
                    )
                  : t(
                      'auto.components.jira.connect.dialog.2e2b69e48e',
                      'Use a self-hosted Jira base URL and a personal access token to browse issues.'
                    )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            if (usingOAuth) {
              void oauth.submit()
            } else {
              void handleConnect()
            }
          }}
        >
          <div className="flex flex-col gap-3">
            <JiraConnectModes
              instanceType={instanceType}
              serverAuthMethod={serverAuthMethod}
              connecting={connecting}
              onInstanceType={(value) => {
                setInstanceType(value)
                clearCredentialsOnModeSwitch()
              }}
              onServerAuthMethod={(value) => {
                setServerAuthMethod(value)
                clearCredentialsOnModeSwitch()
              }}
            />
            {usingOAuth ? (
              <JiraOAuthPicker flow={oauth} onUseToken={() => setShowTokenForm(true)} />
            ) : (
              <>
                <JiraSiteUrlField
                  isServer={isServer}
                  value={siteUrl}
                  error={siteError}
                  disabled={connecting}
                  onChange={(value) => {
                    setSiteUrl(value)
                    clearErrorOnEdit()
                  }}
                />
                {needsIdentity ? (
                  <div className="space-y-2">
                    <Label htmlFor={emailId} variant="dialog-field">
                      {isServerBasic
                        ? t('auto.components.jira.connect.dialog.8d1223fa5c', 'Username')
                        : supportsScopedTokens
                          ? t(
                              'jira.connect.optionalEmail',
                              'Atlassian email (optional for scoped tokens)'
                            )
                          : t('auto.components.jira.connect.dialog.2849ddb295', 'Atlassian email')}
                    </Label>
                    <Input
                      id={emailId}
                      type={isServerBasic ? 'text' : 'email'}
                      placeholder={
                        isServerBasic
                          ? t('auto.components.jira.connect.dialog.be9eba0a1b', 'username')
                          : t('auto.components.jira.connect.dialog.e91b9a4073', 'you@example.com')
                      }
                      {...identityError.props}
                      value={email}
                      onChange={(event) => {
                        setEmail(event.target.value)
                        clearErrorOnEdit()
                      }}
                      disabled={connecting}
                    />
                    {identityError.hint}
                  </div>
                ) : null}
                <div className="space-y-2">
                  <Label htmlFor={tokenId} variant="dialog-field">
                    {isServerBasic
                      ? t('auto.components.jira.connect.dialog.70035652d7', 'Password')
                      : isServer
                        ? t(
                            'auto.components.jira.connect.dialog.730d973bae',
                            'Personal access token'
                          )
                        : t('auto.components.jira.connect.dialog.3d81bf3ab3', 'API token')}
                  </Label>
                  <Input
                    id={tokenId}
                    type="password"
                    placeholder={
                      isServerBasic
                        ? t(
                            'auto.components.jira.connect.dialog.c50abbf340',
                            'Jira account password'
                          )
                        : isServer
                          ? t(
                              'auto.components.jira.connect.dialog.8b9c7b9e7b',
                              'Jira personal access token'
                            )
                          : t(
                              'auto.components.jira.connect.dialog.7b3967c12f',
                              'Atlassian API token'
                            )
                    }
                    value={apiToken}
                    onChange={(event) => {
                      setApiToken(event.target.value)
                      clearErrorOnEdit()
                    }}
                    disabled={connecting}
                    aria-describedby={connectState === 'error' ? errorId : undefined}
                    {...tokenError.props}
                  />
                  {tokenError.hint}
                </div>
                <JiraCredentialHelp
                  isServer={isServer}
                  isServerBasic={isServerBasic}
                  supportsScopedTokens={supportsScopedTokens}
                  storageCopy={credentialStorageCopy}
                  onUseOAuth={
                    showOAuth
                      ? () => {
                          setShowTokenForm(false)
                          clearErrorOnEdit()
                        }
                      : undefined
                  }
                  disabled={connecting}
                />
              </>
            )}
            {connectState === 'error' && connectError ? (
              <p id={errorId} role="alert" className="text-xs text-destructive wrap-anywhere">
                {connectError}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => handleOpenChange(false)}
              disabled={connectState === 'connecting'}
            >
              {t('auto.components.jira.connect.dialog.79e7aaed39', 'Cancel')}
            </Button>
            <Button
              type="submit"
              disabled={
                usingOAuth
                  ? oauth.busy || Boolean(oauth.picker && oauth.chosen.length === 0)
                  : connecting
              }
            >
              {connecting ? (
                <>
                  <LoaderCircle className="size-4 animate-spin" />
                  {t('auto.components.jira.connect.dialog.4a2ab52781', 'Verifying…')}
                </>
              ) : usingOAuth && !oauth.picker ? (
                t('jira.oauth.signIn', 'Sign in with Atlassian')
              ) : (
                t('auto.components.jira.connect.dialog.63ce735809', 'Connect')
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
