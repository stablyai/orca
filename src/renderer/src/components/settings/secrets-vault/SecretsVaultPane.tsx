import { useCallback, useEffect, useState } from 'react'
import { HelpCircle, KeyRound, ShieldAlert, ShieldCheck, Terminal } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentSecretSandboxStatus } from '../../../../../shared/agent-secrets/agent-secret-sandbox'
import { SettingsBadge } from '../form-controls/SettingsFormControls'
import { ApiKeysPane } from '../api-keys/ApiKeysPane'
import { CliVaultPane } from '../cli-vault/CliVaultPane'
import { AgentSecretShieldInfoDialog } from './AgentSecretShieldInfoDialog'
import { SecretsEnvironmentManager } from './SecretsEnvironmentManager'

export function SecretsVaultPane(): React.JSX.Element {
  const t = useTranslate()
  const [shield, setShield] = useState<AgentSecretSandboxStatus | null>(null)
  const [togglingShield, setTogglingShield] = useState(false)
  const [shieldInfoOpen, setShieldInfoOpen] = useState(false)

  const reloadShield = useCallback(async () => {
    if (!window.api?.cliVault?.getShieldStatus) {
      return
    }
    const status = await window.api.cliVault.getShieldStatus()
    setShield(status)
  }, [])

  useEffect(() => {
    void reloadShield()
  }, [reloadShield])

  const handleToggleShield = async (nextEnabled: boolean): Promise<void> => {
    if (!window.api?.cliVault?.setShieldEnabled || togglingShield) {
      return
    }
    setTogglingShield(true)
    try {
      const updated = await window.api.cliVault.setShieldEnabled({ enabled: nextEnabled })
      setShield(updated)
      toast.success(
        updated.enabled
          ? t(
              'settings.secretsVault.shieldEnabledToast',
              'Agent Secret Shield enabled for new agent sessions.'
            )
          : t('settings.secretsVault.shieldDisabledToast', 'Agent Secret Shield disabled.')
      )
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setTogglingShield(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-md border border-border/60 bg-card/50 px-3.5 py-3">
        <div className="flex min-w-0 items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            {shield?.available ? (
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-status-success" />
            ) : (
              <ShieldAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            )}
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">
                  {t('settings.cliVault.shieldTitle', 'Agent secret shield')}
                </span>
                <SettingsBadge tone="muted">
                  {shield === null
                    ? t('settings.cliVault.checking', 'Checking')
                    : shield.available
                      ? shield.backend
                      : t('settings.cliVault.unavailableBadge', 'Unavailable')}
                </SettingsBadge>
                {shield?.enabled ? (
                  <SettingsBadge tone="accent">
                    {t('settings.secretsVault.shieldActiveBadge', 'Auto-shield on')}
                  </SettingsBadge>
                ) : null}
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  className="size-6 text-muted-foreground hover:text-foreground"
                  aria-label={t(
                    'settings.secretsVault.shieldInfoAria',
                    'Learn how Agent Secret Shield works and its trade-offs'
                  )}
                  onClick={() => setShieldInfoOpen(true)}
                >
                  <HelpCircle className="size-3.5" />
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                {t(
                  'settings.secretsVault.shieldShortSummary',
                  'Optional OS sandbox that hides plaintext files on disk (~/.aws, ~/.config/gh, ~/.ssh) from agents. Vaulted CLIs, API keys, and sealed secrets stay protected even when off.'
                )}
              </p>
              <p className="text-2xs text-muted-foreground/85">
                {t(
                  'settings.secretsVault.shieldShortCaveat',
                  'May block sudo, SSH git/GPG, private ~/.npmrc, or external ps/kill. Click ? for full details.'
                )}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2 pt-0.5">
            <Switch
              checked={Boolean(shield?.enabled)}
              disabled={!shield?.available || togglingShield}
              onCheckedChange={(checked) => void handleToggleShield(checked)}
              aria-label={t(
                'settings.secretsVault.shieldToggleAria',
                'Run agents inside Secret Shield'
              )}
            />
          </div>
        </div>
      </div>

      <AgentSecretShieldInfoDialog
        open={shieldInfoOpen}
        onOpenChange={setShieldInfoOpen}
        hiddenPathsCount={shield?.hiddenPaths.length ?? 0}
        backend={shield?.backend ?? 'sandbox'}
      />

      <div className="space-y-2.5">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <Terminal className="size-4 text-muted-foreground" />
          {t('settings.secretsVault.cliVaultHeading', 'CLI Vault')}
        </div>
        <CliVaultPane hideShieldCard />
      </div>

      <div className="space-y-2.5 border-t border-border/60 pt-5">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <KeyRound className="size-4 text-muted-foreground" />
          {t('settings.apiKeys.title', 'API keys')}
        </div>
        <ApiKeysPane hideGlobalSecrets />
      </div>

      <SecretsEnvironmentManager />
    </div>
  )
}
