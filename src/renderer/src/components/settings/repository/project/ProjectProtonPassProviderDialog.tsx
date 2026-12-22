import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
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
import { DialogCancel, DialogDisclosure, DialogError } from '../../../ui/dialog-parts'
import { ProtonPassBrandIcon } from './SecretProviderIcons'

const verifyCommand = 'pass-cli user info'

export function ProjectProtonPassProviderDialog({
  enabled,
  onClose,
  onChange
}: {
  enabled: boolean
  onClose: () => void
  onChange: (enabled: boolean) => Promise<unknown>
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  const save = async (): Promise<void> => {
    setSaving(true)
    setFailed(false)
    try {
      if ((await onChange(!enabled)) === false) {
        setFailed(true)
      } else {
        onClose()
      }
    } catch {
      setFailed(true)
    }
    setSaving(false)
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent size="form" surface="security" busy={saving}>
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <ProtonPassBrandIcon className="size-4.5 text-foreground/85" />
              {t('settings.project.connectors.protonTitle', 'Proton Pass')}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t(
              'settings.project.connectors.protonHelp',
              'Sign in to pass-cli on each execution host. Project terminals and agents can read bound fields without further approval. For one command, leave the field unbound and use orca project run-protected.'
            )}{' '}
            <button
              type="button"
              onClick={() => void openSystemHttpLink('https://protonpass.github.io/pass-cli/')}
              className="inline-flex items-center gap-0.5 underline underline-offset-2 transition-colors hover:text-foreground"
            >
              {t('settings.project.connectors.installOpCli', 'CLI docs')}
              <ExternalLink className="size-3" />
            </button>
          </DialogDescription>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          {enabled
            ? t(
                'settings.project.connectors.protonDisconnect',
                'Disconnect applies to the whole project on hosts that receive the update. Check any hosts named in a sync warning. Saved references, running processes and CLI sessions remain unchanged.'
              )
            : t(
                'settings.project.connectors.protonSetup',
                'Add a secret with a pass://vault/item/field reference, then use Check to verify access. Use IDs when names are duplicated.'
              )}
        </p>
        <DialogDisclosure
          variant="plain"
          status="muted"
          label={t('settings.project.connectors.verifyCliLabel', 'Verify CLI connection')}
        >
          <div className="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-2.5 py-1.5">
            <code className="truncate font-mono text-xs text-foreground">{verifyCommand}</code>
            <CopyTextButton
              text={verifyCommand}
              label={t('settings.project.connectors.copyVerifyCmd', 'Copy verify command')}
            />
          </div>
        </DialogDisclosure>
        {failed ? (
          <DialogError>
            {t(
              'settings.project.connectors.protonFailed',
              'Could not update Proton Pass settings. Try again.'
            )}
          </DialogError>
        ) : null}
        <DialogFooter>
          <DialogCancel variant="ghost" />
          <Button
            type="button"
            size="sm"
            variant={enabled ? 'ghost-muted-destructive' : 'default'}
            disabled={saving}
            onClick={() => void save()}
          >
            {enabled
              ? t('settings.project.connectors.disconnect', 'Disconnect')
              : t('common.save', 'Save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
