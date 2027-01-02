import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import type { ProjectOnePasswordConnector } from '#shared/project/project-types'
import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { useTranslate } from '@/i18n/use-translate'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { ProjectSecretProviderDialog } from './ProjectSecretProviderDialog'
import { OnePasswordBrandIcon } from './SecretProviderIcons'
import { useSecretProviderRequest } from './use-secret-provider-request'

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
  const [initialVault] = useState(initialConfig?.vault ?? '')
  const [initialAccount] = useState(initialConfig?.account ?? '')
  const [vault, setVault] = useState(initialVault)
  const [account, setAccount] = useState(initialAccount)
  const { saving, errorText, run } = useSecretProviderRequest()
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(
    () => vault !== initialVault || account !== initialAccount
  )

  const verifyCommand = account.trim() ? `op whoami --account ${account.trim()}` : 'op whoami'

  const handleSubmit = (): void =>
    void run(() =>
      onSave({
        enabled: true,
        ...(vault.trim() ? { vault: vault.trim() } : {}),
        ...(account.trim() ? { account: account.trim() } : {}),
        ...(initialConfig?.connectHost ? { connectHost: initialConfig.connectHost } : {})
      })
    )

  return (
    <ProjectSecretProviderDialog
      open={open}
      saving={saving}
      errorText={errorText}
      connected={initialConfig?.enabled}
      title={
        <>
          <OnePasswordBrandIcon className="size-4.5 text-foreground/85" />
          {initialConfig?.enabled
            ? t('settings.project.connectors.opTitle', '1Password')
            : t('settings.project.connectors.connectOpTitle', 'Connect 1Password')}
        </>
      }
      description={
        <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span>
            {t(
              'settings.project.connectors.opLocalHelp',
              'Uses the 1Password CLI (op) signed in on this machine.'
            )}
          </span>
          <button
            type="button"
            onClick={() => void openSystemHttpLink(OP_CLI_DOCS_URL)}
            className="inline-flex items-center gap-0.5 underline underline-offset-2 transition-colors hover:text-foreground"
          >
            {t('settings.project.connectors.installOpCli', 'CLI docs')}
            <ExternalLink className="size-3" />
          </button>
        </span>
      }
      verifyHelp={t(
        'settings.project.connectors.opVerifyHelp',
        'Run this in a terminal to confirm the 1Password CLI is signed in:'
      )}
      verifyCommand={verifyCommand}
      onOpenChange={onOpenChange}
      onInteractOutside={guardOutsideDismiss}
      onSubmit={handleSubmit}
      onDisconnect={() => void run(onDisconnect)}
    >
      <div className="space-y-1.5">
        <Label htmlFor="op-default-vault" variant="dialog-field">
          {t('settings.project.connectors.opVaultLabel', 'Default vault (optional)')}
        </Label>
        <Input
          id="op-default-vault"
          value={vault}
          autoFocus
          disabled={saving}
          onChange={(e) => setVault(e.target.value)}
          placeholder={t('settings.project.connectors.opVaultPlaceholder', 'Engineering')}
        />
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
          placeholder={t('settings.project.connectors.opAccountPlaceholder', 'my.1password.com')}
          variant="code"
        />
      </div>
    </ProjectSecretProviderDialog>
  )
}
