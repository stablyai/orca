import { useCallback, useEffect, useState } from 'react'
import { Check, Plus, ShieldAlert } from 'lucide-react'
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
  const isProviderMode = execution.authMode === 'provider'
  const supportsClaudeProvider = isBotAgentCompatibleWithProvider(bot.agent, 'claude')

  const [providers, setProviders] = useState<ProviderConfigPublicView[]>([])
  const [loading, setLoading] = useState(false)
  const [creating, setCreating] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<BotProviderConnectionTestOutcome | null>(null)
  const [busy, setBusy] = useState(false)

  const selectedProvider = providers.find((item) => item.id === execution.providerId) ?? null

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
      <SettingsInsetGroup title={t('settings.bots.provider.title', 'Authentication & Provider')}>
        <SettingsInsetRow
          title={t('settings.bots.provider.hostDefault', 'Host default authentication')}
          detail={t(
            'settings.bots.provider.adapterUnsupported',
            'Independent API providers are currently available for Claude bots.'
          )}
          wrapDetail
        />
      </SettingsInsetGroup>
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
      await reloadProviders()
      await update({
        execution: {
          authMode: 'provider',
          providerId: created.id,
          ...(execution.modelOverride ? { modelOverride: execution.modelOverride } : {})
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
      <SettingsInsetGroup
        title={t('settings.bots.provider.title', 'Authentication & Provider')}
        foot={t(
          'settings.bots.provider.isolationFoot',
          'Independent provider mode strips host subscription auth and uses only the bound API key and endpoint. Incomplete configuration fails instead of falling back.'
        )}
      >
        <button
          type="button"
          role="radio"
          aria-checked={!isProviderMode}
          disabled={busy}
          onClick={() =>
            void runWithBusy(setBusy, async () => {
              await update({ execution: null })
              setTestResult(null)
            })
          }
          className="block w-full text-left outline-none transition-colors hover:bg-accent/60 focus-visible:bg-accent/60"
        >
          <SettingsInsetRow
            title={t('settings.bots.provider.hostDefault', 'Host default authentication')}
            detail={t(
              'settings.bots.provider.hostDefaultDescription',
              'Use this device’s default Claude login and account selection.'
            )}
            wrapDetail
            end={!isProviderMode ? <Check aria-hidden className="size-4 text-foreground" /> : null}
          />
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={isProviderMode}
          disabled={busy}
          onClick={() =>
            void runWithBusy(setBusy, async () => {
              const first = providers.find((item) =>
                isBotAgentCompatibleWithProvider(bot.agent, item.adapter)
              )
              await update({
                execution: {
                  authMode: 'provider',
                  ...(first ? { providerId: first.id } : {}),
                  ...(execution.modelOverride ? { modelOverride: execution.modelOverride } : {})
                }
              })
            })
          }
          className="block w-full text-left outline-none transition-colors hover:bg-accent/60 focus-visible:bg-accent/60"
        >
          <SettingsInsetRow
            title={t('settings.bots.provider.independent', 'Independent API Provider')}
            detail={t(
              'settings.bots.provider.independentDescription',
              'Bind a dedicated Claude API key, endpoint, and model isolated from host sessions.'
            )}
            wrapDetail
            end={isProviderMode ? <Check aria-hidden className="size-4 text-foreground" /> : null}
          />
        </button>
      </SettingsInsetGroup>

      {(bot.sharedFrom || bot.importedFrom) &&
      isProviderMode &&
      !selectedProvider?.hasCredential ? (
        <div className="flex items-start gap-2 rounded-lg border border-border bg-secondary/40 px-3 py-2 text-xs text-muted-foreground">
          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-foreground" />
          <span>
            {t(
              'settings.bots.provider.sharedBindingNotice',
              'Shared or imported bots never carry API keys. Bind a provider credential on this execution device ({{hostId}}) before running.',
              { hostId: bot.hostId }
            )}
          </span>
        </div>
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
                    variant={item.id === execution.providerId ? 'default' : 'outline'}
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void runWithBusy(setBusy, async () => {
                        await update({
                          execution: {
                            authMode: 'provider',
                            providerId: item.id,
                            ...(execution.modelOverride
                              ? { modelOverride: execution.modelOverride }
                              : {})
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
                key={`${selectedProvider.id}:${selectedProvider.baseUrl ?? ''}:${execution.modelOverride ?? ''}`}
                provider={selectedProvider}
                modelOverride={execution.modelOverride ?? ''}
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
