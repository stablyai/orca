import { useState } from 'react'
import { Terminal } from 'lucide-react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { getManagedAccountPrimaryLabel } from '#shared/agent-accounts/managed-account-display-names'
import {
  EXTERNAL_USAGE_PROVIDERS,
  SYSTEM_DEFAULT_USAGE_ACCOUNT_KEY,
  type ExternalUsageOutputFormat,
  type ExternalUsageProvider,
  type ExternalUsageSourcesSettings,
  type ExternalUsageTestResult,
  type ProviderUsageSourceSetting
} from '#shared/agent-usage/rate-limits/external-usage-source-types'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { ExternalCommandFields } from './ExternalCommandFields'
import {
  buildDraftCommandConfig,
  countExternalProviders,
  formatCommandArgs,
  updateAccountOverride,
  updateProviderSetting
} from './usage-sources-draft'

const PROVIDER_LABELS: Record<ExternalUsageProvider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity'
}

type UsageSourcesModel = Pick<
  AccountsPaneSectionModel,
  | 'isRemoteAccountScope'
  | 'settings'
  | 'updateSettings'
  | 'visibleClaudeAccounts'
  | 'visibleCodexAccounts'
>

export function UsageSourcesSetting({ model }: { model: UsageSourcesModel }) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  if (model.isRemoteAccountScope || isWebClientLocation()) {
    return null
  }
  const count = countExternalProviders(model.settings.externalUsageSources)
  const summary =
    count > 0
      ? t('accounts.usageSources.summaryExternal', '{{value0}} external', { value0: count })
      : t('accounts.usageSources.summaryNative', 'Native (Orca)')

  return (
    <>
      <SettingsGroup>
        <div className="flex items-center justify-between gap-4 px-5 py-3">
          <div className="min-w-0">
            <div className="text-sm font-medium">
              {t('accounts.usageSources.title', 'Usage sources')}
            </div>
            <p className="text-settings-detail text-muted-foreground">
              {t(
                'accounts.usageSources.description',
                'Choose native Orca polling or a non-Orca command per harness or account.'
              )}
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
            <Terminal className="size-3.5" />
            <span>{summary}</span>
          </Button>
        </div>
      </SettingsGroup>
      {open && <UsageSourcesDialog model={model} onClose={() => setOpen(false)} />}
    </>
  )
}

function AccountOverridesSection({
  provider,
  current,
  accountRows,
  onOverrideChange
}: {
  provider: ExternalUsageProvider
  current: ProviderUsageSourceSetting
  accountRows: { id: string | null; label: string }[]
  onOverrideChange: (
    accountId: string | null,
    override: ProviderUsageSourceSetting['accounts'] extends Record<string, infer V> | undefined
      ? V | null
      : null
  ) => void
}) {
  const t = useTranslate()
  return (
    <div className="space-y-2 pt-2">
      <div className="text-sm font-medium">
        {t('accounts.usageSources.perAccount', 'Per-account overrides')}
      </div>
      {accountRows.map((row) => {
        const key = row.id ?? SYSTEM_DEFAULT_USAGE_ACCOUNT_KEY
        const ov = current.accounts?.[key]
        const modeValue = ov ? ov.mode : 'inherit'
        return (
          <div
            key={key}
            className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2"
          >
            <span className="mr-auto min-w-0 truncate text-xs font-medium">{row.label}</span>
            <select
              data-provider={provider}
              className="h-7 rounded-md border border-border bg-background px-2 text-xs"
              value={modeValue}
              onChange={(e) => {
                const val = e.target.value
                onOverrideChange(
                  row.id,
                  val === 'inherit'
                    ? null
                    : {
                        mode: val === 'external' ? 'external' : 'native',
                        ...(val === 'external' && ov?.external ? { external: ov.external } : {})
                      }
                )
              }}
            >
              <option value="inherit">{t('accounts.usageSources.modeInherit', 'Inherit')}</option>
              <option value="native">{t('accounts.usageSources.modeNative', 'Native')}</option>
              <option value="external">
                {t('accounts.usageSources.modeExternal', 'External')}
              </option>
            </select>
            {modeValue === 'external' && (
              <Input
                className="h-7 w-40"
                placeholder={t('accounts.usageSources.selector', 'Account selector')}
                value={ov?.external?.accountSelector ?? ''}
                onChange={(e) =>
                  onOverrideChange(row.id, {
                    mode: 'external',
                    external: {
                      command: ov?.external?.command ?? '',
                      ...(ov?.external?.args ? { args: ov.external.args } : {}),
                      ...(ov?.external?.format ? { format: ov.external.format } : {}),
                      accountSelector: e.target.value
                    }
                  })
                }
              />
            )}
          </div>
        )
      })}
    </div>
  )
}

function UsageSourcesDialog({ model, onClose }: { model: UsageSourcesModel; onClose: () => void }) {
  const t = useTranslate()
  const [draft, setDraft] = useState<ExternalUsageSourcesSettings>(() =>
    structuredClone(model.settings.externalUsageSources ?? {})
  )
  const [provider, setProvider] = useState<ExternalUsageProvider>('claude')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<ExternalUsageTestResult | null>(null)

  const current = draft[provider] ?? { mode: 'native' as const }
  const format: ExternalUsageOutputFormat = current.external?.format ?? 'orca-v1'
  const command = current.external?.command ?? ''
  const argsText = formatCommandArgs(current.external?.args)
  const cacheTtlText = String(current.external?.cacheTtlSeconds ?? 45)
  const fallbackToNative = current.external?.fallbackToNative === true

  const updateExternal = (
    patch: Partial<{
      command: string
      argsText: string
      format: ExternalUsageOutputFormat
      cacheTtlText: string
      fallbackToNative: boolean
    }>
  ) => {
    const nextConfig = buildDraftCommandConfig({
      command: patch.command ?? command,
      argsText: patch.argsText ?? argsText,
      format: patch.format ?? format,
      cacheTtlText: patch.cacheTtlText ?? cacheTtlText,
      fallbackToNative: patch.fallbackToNative ?? fallbackToNative,
      provider
    })
    setDraft((prev) =>
      updateProviderSetting(prev, provider, { ...current, mode: 'external', external: nextConfig })
    )
    setTestResult(null)
  }

  const handleTest = async () => {
    const testFn = window.api.rateLimits.testExternalUsageSource
    if (!testFn || !command.trim()) {
      return
    }
    setTesting(true)
    setTestResult(null)
    try {
      const config = buildDraftCommandConfig({
        command,
        argsText,
        format,
        cacheTtlText,
        fallbackToNative,
        provider
      })
      setTestResult(await testFn(provider, config, { accountId: null }))
    } finally {
      setTesting(false)
    }
  }

  const sysDefault = { id: null, label: t('accounts.usageSources.systemDefault', 'System default') }
  const accountRows: { id: string | null; label: string }[] =
    provider === 'claude'
      ? [
          sysDefault,
          ...model.visibleClaudeAccounts.map((a) => ({
            id: a.id,
            label: getManagedAccountPrimaryLabel(a)
          }))
        ]
      : provider === 'codex'
        ? [
            sysDefault,
            ...model.visibleCodexAccounts.map((a) => ({
              id: a.id,
              label: getManagedAccountPrimaryLabel(a)
            }))
          ]
        : [sysDefault]

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('accounts.usageSources.title', 'Usage sources')}</DialogTitle>
          <DialogDescription>
            {t(
              'accounts.usageSources.dialogDescription',
              'Configure native Orca usage checks or an external CLI per harness and account. Commands run without a shell.'
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="flex gap-2">
          {EXTERNAL_USAGE_PROVIDERS.map((item) => {
            const label =
              draft[item]?.mode === 'external'
                ? t('accounts.usageSources.providerExternalTab', '{{value0}} · ext', {
                    value0: PROVIDER_LABELS[item]
                  })
                : PROVIDER_LABELS[item]
            return (
              <Button
                key={item}
                variant={provider === item ? 'default' : 'outline'}
                size="sm"
                onClick={() => {
                  setProvider(item)
                  setTestResult(null)
                }}
              >
                {label}
              </Button>
            )
          })}
        </div>

        <div className="scrollbar-sleek max-h-[60vh] space-y-4 overflow-y-auto border-y py-4 pr-1">
          <div className="flex items-center justify-between gap-4">
            <Label>{t('accounts.usageSources.defaultSource', 'Default source')}</Label>
            <div className="flex gap-2">
              <Button
                variant={current.mode === 'native' ? 'default' : 'outline'}
                size="sm"
                onClick={() =>
                  setDraft((prev) =>
                    updateProviderSetting(prev, provider, { ...current, mode: 'native' })
                  )
                }
              >
                {t('accounts.usageSources.native', 'Native (Orca)')}
              </Button>
              <Button
                variant={current.mode === 'external' ? 'default' : 'outline'}
                size="sm"
                onClick={() =>
                  setDraft((prev) =>
                    updateProviderSetting(prev, provider, {
                      ...current,
                      mode: 'external',
                      external: current.external ?? { command: '', format: 'orca-v1' }
                    })
                  )
                }
              >
                {t('accounts.usageSources.external', 'External tool')}
              </Button>
            </div>
          </div>

          {current.mode === 'external' && (
            <ExternalCommandFields
              provider={provider}
              format={format}
              command={command}
              argsText={argsText}
              cacheTtlText={cacheTtlText}
              fallbackToNative={fallbackToNative}
              testing={testing}
              testResult={testResult}
              onChange={updateExternal}
              onTest={() => void handleTest()}
            />
          )}

          {accountRows.length > 0 && (
            <AccountOverridesSection
              provider={provider}
              current={current}
              accountRows={accountRows}
              onOverrideChange={(accountId, override) =>
                setDraft((prev) => updateAccountOverride(prev, provider, accountId, override))
              }
            />
          )}
        </div>

        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">{t('accounts.usageSources.cancel', 'Cancel')}</Button>
          </DialogClose>
          <Button
            onClick={() => {
              model.updateSettings({ externalUsageSources: draft })
              onClose()
            }}
          >
            {t('accounts.usageSources.save', 'Save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
