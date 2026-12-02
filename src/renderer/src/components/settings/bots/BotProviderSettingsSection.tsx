import { useCallback, useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  SettingsInsetGroup,
  SettingsInsetRow
} from '@/components/bots/settings-view/BotSettingsRows'
import { useTranslate } from '@/i18n/use-translate'
import {
  createBotProvider,
  deleteBotProvider,
  deleteBotProviderCredential,
  listBotProviders,
  setBotProviderCredential,
  testBotProvider,
  updateBotProvider,
  type BotProviderConnectionTestOutcome
} from '@/lib/bot-providers'
import type { Bot } from '../../../../../shared/bot-types'
import {
  isBotAgentCompatibleWithProvider,
  normalizeBotExecutionConfig,
  type ProviderConfigPublicView
} from '../../../../../shared/bots/bot-provider-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { BotProviderAuthModeGroup } from './BotProviderAuthModeGroup'
import { BotProviderBindingBanner } from './BotProviderBindingBanner'
import { BotProviderCreateForm, type NewBotProviderDraft } from './BotProviderCreateForm'
import { BotProviderSelectedDetails } from './BotProviderSelectedDetails'

type Update = (updates: BotUpdateParams['updates']) => Promise<Bot | null>

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function fetchProvidersWithLoading(
  bot: Bot,
  setLoading: (loading: boolean) => void,
  setProviders: (providers: ProviderConfigPublicView[]) => void
): Promise<void> {
  setLoading(true)
  try {
    setProviders(await listBotProviders(bot))
  } catch (error) {
    toast.error(errorText(error))
  } finally {
    setLoading(false)
  }
}

async function runWithBusy(
  setBusy: (busy: boolean) => void,
  work: () => Promise<void>
): Promise<boolean> {
  setBusy(true)
  try {
    await work()
    return true
  } catch (error) {
    toast.error(errorText(error))
    return false
  } finally {
    setBusy(false)
  }
}

async function runProviderConnectionTest(input: {
  bot: Bot
  providerId: string
  modelOverride?: string
  setTesting: (testing: boolean) => void
  setTestResult: (result: BotProviderConnectionTestOutcome | null) => void
  reloadProviders: () => Promise<void>
}): Promise<void> {
  input.setTesting(true)
  input.setTestResult(null)
  try {
    const outcome = await testBotProvider(input.bot, {
      providerId: input.providerId,
      modelOverride: input.modelOverride
    })
    input.setTestResult(outcome)
    if (outcome.ok) {
      await input.reloadProviders()
    }
  } catch (error) {
    toast.error(errorText(error))
  } finally {
    input.setTesting(false)
  }
}

export function BotProviderSettingsSection({
  bot,
  update
}: {
  bot: Bot
  update: Update
}): React.JSX.Element {
  const t = useTranslate()
  const execution = normalizeBotExecutionConfig(bot.execution)
  const isBindingRequired = execution.authMode === 'provider_binding_required'
  const isBoundProvider = execution.authMode === 'provider'
  const supportsClaudeProvider = isBotAgentCompatibleWithProvider(bot.agent, 'claude')

  const [providers, setProviders] = useState<ProviderConfigPublicView[]>([])
  const [loading, setLoading] = useState(false)
  const [creating, setCreating] = useState(false)
  const [pickingProvider, setPickingProvider] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<BotProviderConnectionTestOutcome | null>(null)
  const [busy, setBusy] = useState(false)

  const isProviderMode = isBoundProvider || isBindingRequired || pickingProvider
  const boundProviderId = isBoundProvider ? execution.providerId : undefined
  const modelOverride =
    execution.authMode === 'provider' || execution.authMode === 'provider_binding_required'
      ? execution.modelOverride
      : undefined
  const selectedProvider = providers.find((item) => item.id === boundProviderId) ?? null

  const reloadProviders = useCallback(
    () => fetchProvidersWithLoading(bot, setLoading, setProviders),
    [bot]
  )

  useEffect(() => {
    if (supportsClaudeProvider) {
      void reloadProviders()
    }
  }, [reloadProviders, supportsClaudeProvider])

  const activeTestResult =
    selectedProvider && testResult?.providerId === selectedProvider.id ? testResult : null

  if (!supportsClaudeProvider) {
    return (
      <BotProviderAuthModeGroup
        supportsClaudeProvider={false}
        hasIncompatibleBinding={isBoundProvider || isBindingRequired}
        isProviderMode={false}
        busy={busy}
        onSelectHostDefault={() =>
          void runWithBusy(setBusy, async () => {
            await update({ execution: null })
          })
        }
        onSelectIndependentProvider={() => {}}
      />
    )
  }

  const handleCreate = async (draft: NewBotProviderDraft): Promise<boolean> => {
    if (!draft.displayName) {
      toast.error(t('settings.bots.provider.nameRequired', 'Enter a provider name.'))
      return false
    }
    return runWithBusy(setBusy, async () => {
      const created = await createBotProvider(bot, {
        ...draft,
        adapter: 'claude',
        protocol: 'anthropic-messages'
      })
      setCreating(false)
      setPickingProvider(false)
      await reloadProviders()
      await update({
        execution: {
          authMode: 'provider',
          providerId: created.id,
          ...(modelOverride ? { modelOverride } : {})
        }
      })
      toast.success(t('settings.bots.provider.created', 'Provider saved'))
    })
  }

  const handleReplaceKey = async (apiKey: string): Promise<boolean> => {
    if (!selectedProvider) {
      return false
    }
    return runWithBusy(setBusy, async () => {
      await setBotProviderCredential(bot, selectedProvider.id, apiKey)
      await reloadProviders()
      toast.success(t('settings.bots.provider.keySaved', 'API key stored in system keychain'))
    })
  }

  const handleTest = async (modelDraft: string): Promise<void> => {
    if (!selectedProvider) {
      return
    }
    await runProviderConnectionTest({
      bot,
      providerId: selectedProvider.id,
      modelOverride: modelDraft.trim() || undefined,
      setTesting,
      setTestResult,
      reloadProviders
    })
  }

  return (
    <div className="flex flex-col gap-3">
      <BotProviderAuthModeGroup
        supportsClaudeProvider
        hasIncompatibleBinding={false}
        isProviderMode={isProviderMode}
        busy={busy}
        onSelectHostDefault={() =>
          void runWithBusy(setBusy, async () => {
            setPickingProvider(false)
            setCreating(false)
            await update({ execution: null })
            setTestResult(null)
          })
        }
        onSelectIndependentProvider={() => {
          const first = providers.find((item) =>
            isBotAgentCompatibleWithProvider(bot.agent, item.adapter)
          )
          if (!first) {
            setPickingProvider(true)
            setCreating(true)
            return
          }
          void runWithBusy(setBusy, async () => {
            setPickingProvider(false)
            await update({
              execution: {
                authMode: 'provider',
                providerId: first.id,
                ...(modelOverride ? { modelOverride } : {})
              }
            })
          })
        }}
      />

      {isBindingRequired ||
      ((bot.sharedFrom || bot.importedFrom) &&
        isProviderMode &&
        !selectedProvider?.hasCredential) ? (
        <BotProviderBindingBanner bot={bot} />
      ) : null}

      {isProviderMode ? (
        <SettingsInsetGroup
          title={t('settings.bots.provider.configuration', 'Provider configuration')}
          action={
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() => setCreating((open) => !open)}
            >
              <Plus className="size-3.5" />
              {t('settings.bots.provider.new', 'New provider')}
            </Button>
          }
        >
          <SettingsInsetRow
            title={t('settings.bots.provider.executionHost', 'Execution device')}
            value={bot.hostId}
          />
          <div className="flex flex-col gap-2.5 px-3 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                {t('settings.bots.provider.selectProvider', 'Bound provider')}
              </span>
              {loading ? (
                <span className="text-xs text-muted-foreground">
                  {t('common.loading', 'Loading…')}
                </span>
              ) : null}
            </div>

            {providers.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {providers.map((item) => (
                  <Button
                    key={item.id}
                    type="button"
                    variant={item.id === boundProviderId ? 'default' : 'outline'}
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void runWithBusy(setBusy, async () => {
                        setPickingProvider(false)
                        await update({
                          execution: {
                            authMode: 'provider',
                            providerId: item.id,
                            ...(modelOverride ? { modelOverride } : {})
                          }
                        })
                      })
                    }
                  >
                    {item.displayName}
                    {!item.hasCredential ? (
                      <Badge variant="warning" className="ml-1">
                        {t('settings.bots.provider.noKey', 'No key')}
                      </Badge>
                    ) : null}
                  </Button>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t(
                  'settings.bots.provider.empty',
                  'No providers configured on this device yet. Create one below.'
                )}
              </p>
            )}

            {creating ? (
              <BotProviderCreateForm
                busy={busy}
                onSave={handleCreate}
                onCancel={() => setCreating(false)}
              />
            ) : null}

            {selectedProvider ? (
              <BotProviderSelectedDetails
                key={`${selectedProvider.id}:${selectedProvider.baseUrl ?? ''}:${modelOverride ?? ''}`}
                provider={selectedProvider}
                modelOverride={modelOverride ?? ''}
                busy={busy}
                testing={testing}
                testResult={activeTestResult}
                onReplaceKey={handleReplaceKey}
                onDeleteKey={async () => {
                  await runWithBusy(setBusy, async () => {
                    await deleteBotProviderCredential(bot, selectedProvider.id)
                    await reloadProviders()
                    toast.success(t('settings.bots.provider.keyRemoved', 'API key removed'))
                  })
                }}
                onDeleteProvider={async () => {
                  await runWithBusy(setBusy, async () => {
                    await deleteBotProvider(bot, selectedProvider.id)
                    await reloadProviders()
                    toast.success(t('settings.bots.provider.deleted', 'Provider deleted'))
                  })
                }}
                onUpdateBaseUrl={async (baseUrl) => {
                  await runWithBusy(setBusy, async () => {
                    await updateBotProvider(bot, {
                      providerId: selectedProvider.id,
                      baseUrl: baseUrl.trim() || null
                    })
                    await reloadProviders()
                    toast.success(
                      t(
                        'settings.bots.provider.baseUrlSaved',
                        'Endpoint updated; re-test connection to verify.'
                      )
                    )
                  })
                }}
                onSaveModelOverride={async (model) => {
                  await runWithBusy(setBusy, async () => {
                    const trimmed = model.trim()
                    await update({
                      execution: {
                        authMode: 'provider',
                        providerId: selectedProvider.id,
                        ...(trimmed ? { modelOverride: trimmed } : {})
                      }
                    })
                    toast.success(t('settings.bots.provider.modelSaved', 'Model override saved'))
                  })
                }}
                onTestConnection={handleTest}
              />
            ) : null}
          </div>
        </SettingsInsetGroup>
      ) : null}
    </div>
  )
}
