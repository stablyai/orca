import { useCallback, useEffect, useState } from 'react'
import { KeyRound, Terminal } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentSecretSandboxStatus } from '../../../../../shared/agent-secrets/agent-secret-sandbox'
import type { AgentSecretShieldConfig } from '../../../../../shared/agent-secrets/file-protection-rules'
import { ApiKeysPane } from '../api-keys/ApiKeysPane'
import { CliVaultPane } from '../cli-vault/CliVaultPane'
import { AgentFileProtectionCard } from './AgentFileProtectionCard'
import { AgentSecretShieldInfoDialog } from './AgentSecretShieldInfoDialog'
import { SecretsEnvironmentManager } from './SecretsEnvironmentManager'

export function SecretsVaultPane(): React.JSX.Element {
  const t = useTranslate()
  const [shield, setShield] = useState<AgentSecretSandboxStatus | null>(null)
  const [savingShield, setSavingShield] = useState(false)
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

  const handleUpdateShieldConfig = async (
    patch: Partial<AgentSecretShieldConfig>
  ): Promise<void> => {
    if (!window.api?.cliVault?.updateShieldConfig || savingShield) {
      return
    }
    setSavingShield(true)
    try {
      const updated = await window.api.cliVault.updateShieldConfig(patch)
      setShield(updated)
      if (patch.enabled !== undefined) {
        toast.success(
          updated.enabled
            ? t(
                'settings.secretsVault.shieldEnabledToast',
                'Hard OS surgical protection enabled for new agent sessions.'
              )
            : t(
                'settings.secretsVault.shieldDisabledToast',
                'Hard OS surgical protection disabled.'
              )
        )
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setSavingShield(false)
    }
  }

  return (
    <div className="space-y-6">
      <AgentFileProtectionCard
        shield={shield}
        saving={savingShield}
        onUpdateConfig={handleUpdateShieldConfig}
        onOpenInfo={() => setShieldInfoOpen(true)}
      />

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
