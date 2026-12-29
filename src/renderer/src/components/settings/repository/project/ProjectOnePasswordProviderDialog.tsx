import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import type { ProjectOnePasswordConnector } from '../../../../../../shared/project/project-types'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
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
import { DialogCancel, DialogDisclosure, DialogError } from '../../../ui/dialog-parts'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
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
  const initialVault = initialConfig?.vault ?? ''
  const initialAccount = initialConfig?.account ?? ''
  const [vault, setVault] = useState(initialVault)
  const [account, setAccount] = useState(initialAccount)
  const [saving, setSaving] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(
    () => vault !== initialVault || account !== initialAccount
  )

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
        ...(initialConfig?.connectHost ? { connectHost: initialConfig.connectHost } : {})
      })
      setSaving(false)
    } catch (error) {
      setSaving(false)
      setErrorText(errorMessage(error))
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
      setErrorText(errorMessage(error))
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent
        size="form"
        busy={saving}
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
      >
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
                <code className="truncate font-mono text-xs text-foreground">{verifyCommand}</code>
                <CopyTextButton
                  text={verifyCommand}
                  label={t('settings.project.connectors.copyVerifyCmd', 'Copy verify command')}
                />
              </div>
            </div>
          </DialogDisclosure>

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
