import { useState } from 'react'
import { Check, ExternalLink } from 'lucide-react'
import type { ProjectOnePasswordConnector } from '../../../../../../shared/project/project-types'
import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import {
  DialogCancel,
  DialogDisclosure,
  DialogError,
  DialogWarning
} from '../../../ui/dialog-parts'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../../ui/tabs'
import { OnePasswordBrandIcon } from './SecretProviderIcons'

const OP_CLI_DOCS_URL = 'https://developer.1password.com/docs/cli/get-started/'

type ProjectOnePasswordProviderDialogProps = {
  open: boolean
  initialConfig?: ProjectOnePasswordConnector
  onOpenChange: (open: boolean) => void
  onSave: (config: ProjectOnePasswordConnector) => Promise<void>
  onDisconnect: () => Promise<void>
}

export function ProjectOnePasswordProviderDialog({
  open,
  initialConfig,
  onOpenChange,
  onSave,
  onDisconnect
}: ProjectOnePasswordProviderDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [vault, setVault] = useState(initialConfig?.vault ?? '')
  const [account, setAccount] = useState(initialConfig?.account ?? '')
  const [connectHost, setConnectHost] = useState(initialConfig?.connectHost ?? '')
  const [activeTab, setActiveTab] = useState<'local' | 'cloud'>('local')
  const [saving, setSaving] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)

  const localConfigured = Boolean(initialConfig?.enabled || account.trim())
  const cloudConfigured = Boolean(connectHost.trim())
  const verifyCommand = account.trim() ? `op whoami --account ${account.trim()}` : 'op whoami'

  const handleSubmit = async (event?: React.FormEvent): Promise<void> => {
    event?.preventDefault()
    setSaving(true)
    setErrorText(null)
    try {
      await onSave({
        enabled: true,
        ...(vault.trim() ? { vault: vault.trim() } : {}),
        ...(account.trim() ? { account: account.trim() } : {}),
        ...(connectHost.trim() ? { connectHost: connectHost.trim() } : {})
      })
      setSaving(false)
    } catch (error) {
      setSaving(false)
      setErrorText(error instanceof Error ? error.message : String(error))
    }
  }

  const handleDisconnect = async (): Promise<void> => {
    setSaving(true)
    setErrorText(null)
    try {
      await onDisconnect()
      setSaving(false)
    } catch (error) {
      setSaving(false)
      setErrorText(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent size="form" scrollable busy={saving}>
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <OnePasswordBrandIcon className="size-4.5 text-foreground/85" />
              {initialConfig?.enabled
                ? t('settings.project.connectors.opTitle', '1Password')
                : t('settings.project.connectors.connectOpTitle', 'Connect 1Password')}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t(
              'settings.project.connectors.opDialogDesc',
              'Resolve op:// secret references without saving values in Orca.'
            )}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="op-default-vault" variant="dialog-field">
              {t('settings.project.connectors.opVaultLabel', 'Default vault (optional)')}
            </Label>
            <Input
              id="op-default-vault"
              value={vault}
              disabled={saving}
              onChange={(e) => setVault(e.target.value)}
              placeholder={t('settings.project.connectors.opVaultPlaceholder', 'Engineering')}
            />
          </div>

          <Tabs
            value={activeTab}
            onValueChange={(value) => setActiveTab(value === 'cloud' ? 'cloud' : 'local')}
          >
            <TabsList className="w-full" size="sm">
              <TabsTrigger value="local">
                {t('settings.project.secrets.localHost', 'This device')}
                {localConfigured ? <Check className="size-3 text-status-success" /> : null}
              </TabsTrigger>
              <TabsTrigger value="cloud">
                {t(
                  'settings.project.connectors.cloudSandboxesPreview',
                  'Cloud sandboxes · Preview'
                )}
                {cloudConfigured ? <Check className="size-3 text-status-success" /> : null}
              </TabsTrigger>
            </TabsList>

            <TabsContent value="local" className="mt-2">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-muted-foreground">
                    {t(
                      'settings.project.connectors.opLocalHelp',
                      'Uses the 1Password CLI (op) signed in on this machine.'
                    )}
                  </p>
                  <Button
                    type="button"
                    size="xs"
                    variant="link"
                    onClick={() => void openSystemHttpLink(OP_CLI_DOCS_URL)}
                  >
                    {t('settings.project.connectors.installOpCli', 'CLI docs')}
                    <ExternalLink className="size-3" />
                  </Button>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="op-account" variant="dialog-field">
                    {t('settings.project.connectors.opAccountShort', 'Account (optional)')}
                  </Label>
                  <Input
                    id="op-account"
                    value={account}
                    disabled={saving}
                    onChange={(e) => setAccount(e.target.value)}
                    placeholder={t(
                      'settings.project.connectors.opAccountPlaceholder',
                      'my.1password.com'
                    )}
                    variant="code"
                  />
                </div>

                <DialogDisclosure
                  variant="plain"
                  status="muted"
                  label={t('settings.project.connectors.verifyCliLabel', 'Verify CLI connection')}
                >
                  <div className="space-y-1.5">
                    <p className="text-xs text-muted-foreground">
                      {t(
                        'settings.project.connectors.opVerifyHelp',
                        'Run this in a terminal to confirm the 1Password CLI is signed in:'
                      )}
                    </p>
                    <div className="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-2.5 py-1.5">
                      <code className="truncate font-mono text-xs text-foreground">
                        {verifyCommand}
                      </code>
                      <CopyTextButton
                        text={verifyCommand}
                        label={t(
                          'settings.project.connectors.copyVerifyCmd',
                          'Copy verify command'
                        )}
                      />
                    </div>
                  </div>
                </DialogDisclosure>
              </div>
            </TabsContent>

            <TabsContent value="cloud" className="mt-2">
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="op-connect-host" variant="dialog-field">
                    {t('settings.project.connectors.opConnectServerUrl', 'Connect server URL')}
                  </Label>
                  <Input
                    id="op-connect-host"
                    value={connectHost}
                    disabled={saving}
                    onChange={(e) => setConnectHost(e.target.value)}
                    placeholder={t(
                      'settings.project.connectors.opConnectHostPlaceholder',
                      'https://connect.example.com'
                    )}
                    variant="code"
                  />
                </div>
                <DialogWarning>
                  {t(
                    'settings.project.connectors.opConnectPreviewNote',
                    '1Password Connect authenticates with an access token. Cloud sandbox Connect resolution is in preview.'
                  )}
                </DialogWarning>
              </div>
            </TabsContent>
          </Tabs>

          {errorText ? <DialogError>{errorText}</DialogError> : null}

          <DialogFooter
            start={
              initialConfig?.enabled ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost-muted-destructive"
                  disabled={saving}
                  onClick={() => void handleDisconnect()}
                >
                  {t('settings.project.connectors.disconnect', 'Disconnect')}
                </Button>
              ) : undefined
            }
          >
            <DialogCancel variant="ghost" />
            <Button type="submit" size="sm" disabled={saving}>
              {t('common.save', 'Save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
