import { useCallback, useEffect, useState } from 'react'
import { Globe, ShieldCheck, Trash2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { GlobalSecretsSnapshot } from '../../../../../preload/api/cli-vault/cli-vault-api'
import { SettingsBadge } from '../form-controls/SettingsFormControls'
import {
  ImportDotenvSecretsDialog,
  type DotenvImportBatch
} from '../repository/project/ImportDotenvSecretsDialog'

export function GlobalSecretsSection(): React.JSX.Element {
  const t = useTranslate()
  const [snapshot, setSnapshot] = useState<GlobalSecretsSnapshot | null>(null)
  const [importOpen, setImportOpen] = useState(false)

  const reload = useCallback(async () => {
    if (!window.api?.cliVault?.getGlobalSecrets) {
      return
    }
    const data = await window.api.cliVault.getGlobalSecrets()
    setSnapshot(data)
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const handleImport = async (batch: DotenvImportBatch): Promise<void> => {
    const current = snapshot ?? { envVars: {}, secretDeclarations: [], bindings: [] }
    if (Object.keys(batch.envVars).length > 0) {
      await window.api.cliVault.saveGlobalEnvVars({
        envVars: { ...current.envVars, ...batch.envVars }
      })
    }
    if (batch.secrets.length > 0) {
      const declMap = new Map(current.secretDeclarations.map((d) => [d.name, d]))
      for (const secret of batch.secrets) {
        declMap.set(secret.name, {
          ...(declMap.get(secret.name) ?? { name: secret.name, required: false }),
          agentExposure: secret.agentExposure
        })
        await window.api.cliVault.setGlobalSecretBinding({
          name: secret.name,
          literalValue: secret.value
        })
      }
      await window.api.cliVault.saveGlobalSecretDeclarations({
        declarations: [...declMap.values()]
      })
    }
    toast.success(
      t(
        'settings.cliVault.globalImported',
        'Imported {{secrets}} global secret(s) and {{env}} global env var(s).',
        { secrets: batch.secrets.length, env: Object.keys(batch.envVars).length }
      )
    )
    await reload()
  }

  const toggleShield = async (name: string): Promise<void> => {
    if (!snapshot) {
      return
    }
    const next = snapshot.secretDeclarations.map((d) =>
      d.name === name
        ? {
            ...d,
            agentExposure: d.agentExposure === 'sealed' ? ('direct' as const) : ('sealed' as const)
          }
        : d
    )
    await window.api.cliVault.saveGlobalSecretDeclarations({ declarations: next })
    await reload()
  }

  const removeGlobalSecret = async (name: string): Promise<void> => {
    if (!snapshot) {
      return
    }
    await window.api.cliVault.deleteGlobalSecretBinding({ name })
    await window.api.cliVault.saveGlobalSecretDeclarations({
      declarations: snapshot.secretDeclarations.filter((d) => d.name !== name)
    })
    await reload()
  }

  const removeGlobalEnv = async (key: string): Promise<void> => {
    if (!snapshot) {
      return
    }
    const next = { ...snapshot.envVars }
    delete next[key]
    await window.api.cliVault.saveGlobalEnvVars({ envVars: next })
    await reload()
  }

  const envEntries = Object.entries(snapshot?.envVars ?? {}).toSorted(([a], [b]) =>
    a.localeCompare(b)
  )
  const secrets = snapshot?.secretDeclarations ?? []
  const boundNames = new Set((snapshot?.bindings ?? []).map((b) => b.name))

  return (
    <div className="space-y-3 border-t border-border/60 pt-5">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2 text-sm font-medium">
            <Globe className="size-4 text-muted-foreground" />
            <span>{t('settings.cliVault.globalSecretsTitle', 'Global secrets & environment')}</span>
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.cliVault.globalSecretsDesc',
              'Inherited by every project. Precedence: Folder > Project > Global. Sealed secrets stay hidden from agent env.'
            )}
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
          <Upload className="size-3.5" />
          {t('settings.cliVault.importGlobalDotenv', 'Import .env')}
        </Button>
      </div>

      {secrets.length === 0 && envEntries.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.cliVault.globalSecretsEmpty',
            'No global secrets or env vars yet. Import a .env file or configure project/folder-scoped secrets inside Project Settings.'
          )}
        </p>
      ) : (
        <ul className="divide-y divide-border/60 rounded-md border border-border/60">
          {secrets.map((decl) => (
            <li
              key={`sec:${decl.name}`}
              className="flex items-center justify-between gap-2 px-3 py-2"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="font-mono text-xs">{decl.name}</span>
                <SettingsBadge tone="muted">
                  {decl.agentExposure === 'sealed'
                    ? t('settings.project.secrets.sealedBadge', 'Shielded from agents')
                    : t('settings.project.secrets.modeDirect', 'Direct secret')}
                </SettingsBadge>
                {!boundNames.has(decl.name) ? (
                  <SettingsBadge tone="muted">
                    {t('settings.project.secrets.notSet', 'Not set')}
                  </SettingsBadge>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button size="xs" variant="ghost" onClick={() => void toggleShield(decl.name)}>
                  <ShieldCheck className="size-3.5" />
                  {decl.agentExposure === 'sealed'
                    ? t('settings.project.secrets.allowInAgentEnv', 'Allow in agent env')
                    : t('settings.project.secrets.shieldFromAgents', 'Shield from agents')}
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={t('settings.project.secrets.removeSecret', 'Remove secret')}
                  onClick={() => void removeGlobalSecret(decl.name)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            </li>
          ))}
          {envEntries.map(([key, value]) => (
            <li key={`env:${key}`} className="flex items-center justify-between gap-2 px-3 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="font-mono text-xs">{key}</span>
                <SettingsBadge tone="muted">
                  {t('settings.cliVault.globalEnvBadge', 'env')}
                </SettingsBadge>
                <span className="truncate font-mono text-2xs text-muted-foreground">{value}</span>
              </div>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={t('common.remove', 'Remove')}
                onClick={() => void removeGlobalEnv(key)}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <ImportDotenvSecretsDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        allowProjectScopes={false}
        onImport={handleImport}
      />
    </div>
  )
}
