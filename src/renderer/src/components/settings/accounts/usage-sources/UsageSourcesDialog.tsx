import { useRef, useState } from 'react'
import { Terminal } from 'lucide-react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getManagedAccountPrimaryLabel } from '#shared/agent-accounts/managed-account-display-names'
import {
  EXTERNAL_USAGE_PROVIDERS,
  hasAnyExternalUsageSource,
  isExternalAntigravityAccountId,
  type ExternalUsageCommandConfig,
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
import { Label } from '../../../ui/label'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { AccountUsageOverrides, type UsageSourceAccountRow } from './AccountUsageOverrides'
import { ExternalCommandFields } from './ExternalCommandFields'
import {
  applyExternalCommandTexts,
  buildDraftCommandConfig,
  countExternalProviders,
  hasExternalAccountOverride,
  lacksExternalCommand,
  toExternalCommandTextByProvider,
  updateAccountOverride,
  updateExternalCommandOptions,
  updateProviderSetting,
  type ExternalCommandText,
  type ExternalCommandTextByProvider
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

function useUsageSourceAccountRows(
  provider: ExternalUsageProvider,
  model: UsageSourcesModel
): UsageSourceAccountRow[] {
  const t = useTranslate()
  const antigravityAccounts = useAppStoreKey(
    'rateLimits',
    (rateLimits) => rateLimits.antigravityAccounts
  )
  const systemDefault = {
    id: null,
    label: t('accounts.usageSources.systemDefault', 'System default')
  }
  if (provider === 'antigravity') {
    // Rows only an external command reports have no native account to override.
    const nativeAccounts = (antigravityAccounts ?? []).filter(
      (account) => !isExternalAntigravityAccountId(account.accountId)
    )
    return [
      systemDefault,
      ...nativeAccounts.map((account) => ({
        id: account.accountId,
        label: account.displayName ?? account.email ?? account.accountId
      }))
    ]
  }
  const accounts = provider === 'claude' ? model.visibleClaudeAccounts : model.visibleCodexAccounts
  return [
    systemDefault,
    ...accounts.map((account) => ({
      id: account.id,
      label: getManagedAccountPrimaryLabel(account)
    }))
  ]
}

type ExternalCommandTestRequest = {
  provider: ExternalUsageProvider
  config: ExternalUsageCommandConfig
  isCurrent: () => boolean
  setTesting: (testing: boolean) => void
  setTestResult: (result: ExternalUsageTestResult | null) => void
}

// Module-level because React Compiler cannot compile try/finally inside a component or hook.
async function runExternalCommandTest(request: ExternalCommandTestRequest): Promise<void> {
  const testFn = window.api.rateLimits.testExternalUsageSource
  if (!testFn || !request.config.command) {
    return
  }
  request.setTesting(true)
  request.setTestResult(null)
  try {
    const result = await testFn(request.provider, request.config, { accountId: null })
    if (request.isCurrent()) {
      request.setTestResult(result)
    }
  } finally {
    if (request.isCurrent()) {
      request.setTesting(false)
    }
  }
}

/** Runs one command test at a time; a result that arrives after an edit or tab switch is dropped. */
function useExternalCommandTest(): {
  testing: boolean
  testResult: ExternalUsageTestResult | null
  runTest: (provider: ExternalUsageProvider, config: ExternalUsageCommandConfig) => Promise<void>
  discardTest: () => void
} {
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<ExternalUsageTestResult | null>(null)
  const testRequestGeneration = useRef(0)
  const discardTest = (): void => {
    testRequestGeneration.current += 1
    setTesting(false)
    setTestResult(null)
  }
  const runTest = (
    provider: ExternalUsageProvider,
    config: ExternalUsageCommandConfig
  ): Promise<void> => {
    const requestGeneration = ++testRequestGeneration.current
    return runExternalCommandTest({
      provider,
      config,
      isCurrent: () => requestGeneration === testRequestGeneration.current,
      setTesting,
      setTestResult
    })
  }
  return { testing, testResult, runTest, discardTest }
}

function UsageSourceProviderTabs({
  draft,
  provider,
  onSelect
}: {
  draft: ExternalUsageSourcesSettings
  provider: ExternalUsageProvider
  onSelect: (provider: ExternalUsageProvider) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex gap-2">
      {EXTERNAL_USAGE_PROVIDERS.map((item) => (
        <Button
          key={item}
          variant={provider === item ? 'default' : 'outline'}
          size="sm"
          onClick={() => onSelect(item)}
        >
          {hasAnyExternalUsageSource(draft, item)
            ? t('accounts.usageSources.providerExternalTab', '{{value0}} · ext', {
                value0: PROVIDER_LABELS[item]
              })
            : PROVIDER_LABELS[item]}
        </Button>
      ))}
    </div>
  )
}

function DefaultUsageSourceToggle({
  mode,
  onModeChange
}: {
  mode: ProviderUsageSourceSetting['mode']
  onModeChange: (mode: ProviderUsageSourceSetting['mode']) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-center justify-between gap-4">
      <Label>{t('accounts.usageSources.defaultSource', 'Default source')}</Label>
      <div className="flex gap-2">
        <Button
          variant={mode === 'native' ? 'default' : 'outline'}
          size="sm"
          onClick={() => onModeChange('native')}
        >
          {t('accounts.usageSources.native', 'Native (Orca)')}
        </Button>
        <Button
          variant={mode === 'external' ? 'default' : 'outline'}
          size="sm"
          onClick={() => onModeChange('external')}
        >
          {t('accounts.usageSources.external', 'External tool')}
        </Button>
      </div>
    </div>
  )
}

function UsageSourcesDialog({ model, onClose }: { model: UsageSourcesModel; onClose: () => void }) {
  const t = useTranslate()
  const [draft, setDraft] = useState<ExternalUsageSourcesSettings>(() =>
    structuredClone(model.settings.externalUsageSources ?? {})
  )
  // Raw text per provider so partial input (a trailing space, an open quote) survives re-render.
  const [commandTexts, setCommandTexts] = useState<ExternalCommandTextByProvider>(() =>
    toExternalCommandTextByProvider(model.settings.externalUsageSources ?? {})
  )
  const [provider, setProvider] = useState<ExternalUsageProvider>('claude')
  const [missingCommandProvider, setMissingCommandProvider] =
    useState<ExternalUsageProvider | null>(null)
  const { testing, testResult, runTest, discardTest } = useExternalCommandTest()
  const accountRows = useUsageSourceAccountRows(provider, model)

  const current = draft[provider] ?? { mode: 'native' as const }
  const format: ExternalUsageOutputFormat = current.external?.format ?? 'orca-v1'
  const commandText = commandTexts[provider]
  const editDraft = (
    next: (prev: ExternalUsageSourcesSettings) => ExternalUsageSourcesSettings
  ) => {
    setDraft(next)
    setMissingCommandProvider(null)
    discardTest()
  }
  const editCommandText = (patch: Partial<ExternalCommandText>) => {
    setCommandTexts((prev) => ({ ...prev, [provider]: { ...prev[provider], ...patch } }))
    setMissingCommandProvider(null)
    discardTest()
  }
  const save = () => {
    const next = applyExternalCommandTexts(draft, commandTexts)
    const missing = EXTERNAL_USAGE_PROVIDERS.find((item) => lacksExternalCommand(next[item]))
    if (missing) {
      setProvider(missing)
      setMissingCommandProvider(missing)
      return
    }
    model.updateSettings({ externalUsageSources: next })
    onClose()
  }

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

        <UsageSourceProviderTabs
          draft={draft}
          provider={provider}
          onSelect={(item) => {
            setProvider(item)
            discardTest()
          }}
        />

        <div className="scrollbar-sleek max-h-[60vh] space-y-4 overflow-y-auto border-y py-4 pr-1">
          <DefaultUsageSourceToggle
            mode={current.mode}
            onModeChange={(mode) =>
              editDraft((prev) => updateProviderSetting(prev, provider, { ...current, mode }))
            }
          />

          {(current.mode === 'external' || hasExternalAccountOverride(current)) && (
            <ExternalCommandFields
              provider={provider}
              format={format}
              text={commandText}
              fallbackToNative={current.external?.fallbackToNative === true}
              testing={testing}
              testResult={testResult}
              onTextChange={editCommandText}
              onOptionsChange={(patch) =>
                editDraft((prev) => updateExternalCommandOptions(prev, provider, patch))
              }
              onTest={() =>
                void runTest(
                  provider,
                  buildDraftCommandConfig(current.external, commandText, provider)
                )
              }
            />
          )}

          <AccountUsageOverrides
            provider={provider}
            current={current}
            accountRows={accountRows}
            onOverrideChange={(accountId, override) =>
              editDraft((prev) => updateAccountOverride(prev, provider, accountId, override))
            }
          />
        </div>

        {missingCommandProvider && (
          <p className="text-xs text-destructive">
            {t(
              'accounts.usageSources.missingCommand',
              'Enter an executable for {{value0}}, or set its external sources back to Native.',
              { value0: PROVIDER_LABELS[missingCommandProvider] }
            )}
          </p>
        )}

        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">{t('accounts.usageSources.cancel', 'Cancel')}</Button>
          </DialogClose>
          <Button onClick={save}>{t('accounts.usageSources.save', 'Save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
