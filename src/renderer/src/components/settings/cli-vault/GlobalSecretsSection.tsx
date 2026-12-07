import { useCallback, useEffect, useRef, useState } from 'react'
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
  const [busy, setBusy] = useState(false)
  const queueRef = useRef<Promise<void>>(Promise.resolve())
  const pendingCountRef = useRef(0)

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

  const runSerializedMutation = useCallback(
    (fn: (current: GlobalSecretsSnapshot) => Promise<void>): Promise<void> => {
      pendingCountRef.current += 1
      setBusy(true)
      const task = async (): Promise<void> => {
        try {
          const current = await window.api.cliVault.getGlobalSecrets()
          await fn(current)
          await reload()
        } catch (error) {
          toast.error(error instanceof Error ? error.message : String(error))
        } finally {
          pendingCountRef.current -= 1
          if (pendingCountRef.current === 0) {
            setBusy(false)
          }
        }
      }
      const next = queueRef.current.then(task, task)
      queueRef.current = next
      return next
    },
    [reload]
  )

  const handleImport = (batch: DotenvImportBatch): Promise<void> =>
    runSerializedMutation(async (current) => {
      const sealedNames = new Set(batch.secrets.map((s) => s.name))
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
      const hasOverlappingPlain = batch.secrets.some((s) => Object.hasOwn(current.envVars, s.name))
      if (Object.keys(batch.envVars).length > 0 || hasOverlappingPlain) {
        const remainingEnv = Object.fromEntries(
          Object.entries(current.envVars).filter(([name]) => !sealedNames.has(name))
        )
        await window.api.cliVault.saveGlobalEnvVars({
          envVars: { ...remainingEnv, ...batch.envVars }
        })
      }
      toast.success(
        t(
          'settings.cliVault.globalImported',
          'Imported {{secrets}} global secret(s) and {{env}} global env var(s).',
          { secrets: batch.secrets.length, env: Object.keys(batch.envVars).length }
        )
      )
    })

  const toggleShield = (name: string): Promise<void> =>
    runSerializedMutation(async (current) => {
      const next = current.secretDeclarations.map((d) =>
        d.name === name
          ? {
              ...d,
              agentExposure:
                d.agentExposure === 'sealed' ? ('direct' as const) : ('sealed' as const)
            }
          : d
      )
      await window.api.cliVault.saveGlobalSecretDeclarations({ declarations: next })
    })

  const removeGlobalSecret = (name: string): Promise<void> =>
    runSerializedMutation(async (current) => {
      await window.api.cliVault.deleteGlobalSecretBinding({ name })
      await window.api.cliVault.saveGlobalSecretDeclarations({
        declarations: current.secretDeclarations.filter((d) => d.name !== name)
      })
    })

  const removeGlobalEnv = (key: string): Promise<void> =>
    runSerializedMutation(async (current) => {
      const next = { ...current.envVars }
      delete next[key]
      await window.api.cliVault.saveGlobalEnvVars({ envVars: next })
    })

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
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void toggleShield(decl.name)}
                >
                  <ShieldCheck className="size-3.5" />
                  {decl.agentExposure === 'sealed'
                    ? t('settings.project.secrets.allowInAgentEnv', 'Allow in agent env')
                    : t('settings.project.secrets.shieldFromAgents', 'Shield from agents')}
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  disabled={busy}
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
                disabled={busy}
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
