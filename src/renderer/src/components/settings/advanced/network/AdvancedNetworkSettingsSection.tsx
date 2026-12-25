import type React from 'react'
import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import {
  normalizeProxyBypassRules,
  normalizeProxyUrl,
  PROXY_URL_FAILURE_COPY,
  type ProxyUrlFailureCode
} from '../../../../../../shared/network/network-proxy'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '../../../ui/button'
import { Collapse } from '../../../ui/collapse'
import { Collapsible, CollapsibleTrigger } from '../../../ui/collapsible'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { Textarea } from '../../../ui/textarea'
import { getAdvancedNetworkSearchEntries } from './advanced-network-search'
import { NodeDistMirrorSettingField } from './NodeDistMirrorSettingField'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { useSettingsTargetReveal } from '../../section-layout/settings-target-highlight'
import { NODE_DIST_MIRROR_SETTINGS_TARGET_ID } from '../../navigation/settings-navigation-types'
import { matchesSettingsSearch, normalizeSettingsSearchQuery } from '../../search/settings-search'
import {
  LOCAL_SETTINGS_HOST_SCOPE,
  type SettingsHostScope
} from '@/runtime/hosts/selection/settings-host-scope'
import { useHostNetworkProxyFields } from './use-host-network-proxy-fields'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

export function shouldOpenNetworkProxyConfig(searchQuery: string): boolean {
  return (
    normalizeSettingsSearchQuery(searchQuery) !== '' &&
    matchesSettingsSearch(searchQuery, getAdvancedNetworkSearchEntries())
  )
}

/** Reveal configured proxies so saved values cannot remain hidden. */
export function hasConfiguredNetworkProxy(
  settings: Pick<GlobalSettings, 'httpProxyUrl' | 'httpProxyBypassRules' | 'nodeDistMirrorUrl'>
): boolean {
  return Boolean(
    settings.httpProxyUrl?.trim() ||
    settings.httpProxyBypassRules?.trim() ||
    settings.nodeDistMirrorUrl?.trim()
  )
}

export type HttpProxyUrlDraftState = {
  sourceValue: string
  draft: string
  // A code, so the message follows the UI language.
  error: ProxyUrlFailureCode | null
}

function proxyUrlErrorText(code: ProxyUrlFailureCode, t: Translate = translate): string {
  switch (code) {
    case 'tooLong':
      return t('settings.network.proxyUrlErrors.tooLong', PROXY_URL_FAILURE_COPY.tooLong)
    case 'invalid':
      return t('settings.network.proxyUrlErrors.invalid', PROXY_URL_FAILURE_COPY.invalid)
    case 'unsupportedProtocol':
      return t(
        'settings.network.proxyUrlErrors.unsupportedProtocol',
        PROXY_URL_FAILURE_COPY.unsupportedProtocol
      )
    case 'unsupportedHeadlessProtocol':
      return t(
        'settings.network.proxyUrlErrors.unsupportedHeadlessProtocol',
        PROXY_URL_FAILURE_COPY.unsupportedHeadlessProtocol
      )
    case 'missingHost':
      return t('settings.network.proxyUrlErrors.missingHost', PROXY_URL_FAILURE_COPY.missingHost)
  }
}

export function createHttpProxyUrlDraftState(
  httpProxyUrl: string | undefined
): HttpProxyUrlDraftState {
  const sourceValue = httpProxyUrl ?? ''
  return {
    sourceValue,
    draft: sourceValue,
    error: null
  }
}

function resolveHttpProxyUrlDraftState(
  state: HttpProxyUrlDraftState,
  httpProxyUrl: string | undefined
): HttpProxyUrlDraftState {
  const sourceValue = httpProxyUrl ?? ''
  return state.sourceValue === sourceValue ? state : createHttpProxyUrlDraftState(httpProxyUrl)
}

export function updateHttpProxyUrlDraftState(
  state: HttpProxyUrlDraftState,
  httpProxyUrl: string | undefined,
  draft: string
): HttpProxyUrlDraftState {
  return {
    // Persistence is async; edits after external reload must build on the latest proxy source.
    ...resolveHttpProxyUrlDraftState(state, httpProxyUrl),
    draft,
    error: null
  }
}

export function setHttpProxyUrlDraftErrorState(
  state: HttpProxyUrlDraftState,
  httpProxyUrl: string | undefined,
  error: ProxyUrlFailureCode
): HttpProxyUrlDraftState {
  return {
    ...resolveHttpProxyUrlDraftState(state, httpProxyUrl),
    error
  }
}

export type HttpProxyBypassRulesDraftState = {
  sourceValue: string
  draft: string
}

export function createHttpProxyBypassRulesDraftState(
  httpProxyBypassRules: string | undefined
): HttpProxyBypassRulesDraftState {
  const sourceValue = httpProxyBypassRules ?? ''
  return {
    sourceValue,
    draft: sourceValue
  }
}

function resolveHttpProxyBypassRulesDraftState(
  state: HttpProxyBypassRulesDraftState,
  httpProxyBypassRules: string | undefined
): HttpProxyBypassRulesDraftState {
  const sourceValue = httpProxyBypassRules ?? ''
  return state.sourceValue === sourceValue
    ? state
    : createHttpProxyBypassRulesDraftState(httpProxyBypassRules)
}

export function updateHttpProxyBypassRulesDraftState(
  state: HttpProxyBypassRulesDraftState,
  httpProxyBypassRules: string | undefined,
  draft: string
): HttpProxyBypassRulesDraftState {
  return {
    ...resolveHttpProxyBypassRulesDraftState(state, httpProxyBypassRules),
    draft
  }
}

type AdvancedNetworkSettingsSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  hostScope?: SettingsHostScope
}

export function AdvancedNetworkSettingsSection({
  settings,
  updateSettings,
  hostScope = LOCAL_SETTINGS_HOST_SCOPE
}: AdvancedNetworkSettingsSectionProps): React.JSX.Element {
  const t = useTranslate()
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const {
    isLocalHost,
    effectiveHttpProxyUrl,
    effectiveBypassRules,
    proxyFieldsEditable,
    httpProxySummary,
    updateProxyUrl,
    updateBypassRules
  } = useHostNetworkProxyFields({ hostScope, settings, updateSettings, t })

  const [proxyConfigOpen, setProxyConfigOpen] = useState(false)
  const proxyRevealRef = useSettingsTargetReveal<HTMLDivElement>(() => setProxyConfigOpen(true))
  const proxyConfigForcedOpen =
    shouldOpenNetworkProxyConfig(searchQuery) ||
    hasConfiguredNetworkProxy({
      httpProxyUrl: effectiveHttpProxyUrl,
      httpProxyBypassRules: effectiveBypassRules,
      nodeDistMirrorUrl: isLocalHost ? settings.nodeDistMirrorUrl : undefined
    })
  const proxyConfigExpanded = proxyConfigOpen || proxyConfigForcedOpen

  const [httpProxyUrlDraftState, setHttpProxyUrlDraftState] = useState(() =>
    createHttpProxyUrlDraftState(effectiveHttpProxyUrl)
  )
  const [httpProxyBypassRulesDraftState, setHttpProxyBypassRulesDraftState] = useState(() =>
    createHttpProxyBypassRulesDraftState(effectiveBypassRules)
  )

  const resolvedHttpProxyUrlDraftState = resolveHttpProxyUrlDraftState(
    httpProxyUrlDraftState,
    effectiveHttpProxyUrl
  )
  if (resolvedHttpProxyUrlDraftState !== httpProxyUrlDraftState) {
    // Reconcile external settings before paint so stale network values cannot flash.
    setHttpProxyUrlDraftState(resolvedHttpProxyUrlDraftState)
  }
  const httpProxyUrlDraft = resolvedHttpProxyUrlDraftState.draft
  const httpProxyUrlError = resolvedHttpProxyUrlDraftState.error

  const resolvedHttpProxyBypassRulesDraftState = resolveHttpProxyBypassRulesDraftState(
    httpProxyBypassRulesDraftState,
    effectiveBypassRules
  )
  if (resolvedHttpProxyBypassRulesDraftState !== httpProxyBypassRulesDraftState) {
    // Reconcile local bypass drafts when external settings reload replaces their source.
    setHttpProxyBypassRulesDraftState(resolvedHttpProxyBypassRulesDraftState)
  }
  const httpProxyBypassRulesDraft = resolvedHttpProxyBypassRulesDraftState.draft

  const updateHttpProxyUrlDraft = (draft: string): void => {
    setHttpProxyUrlDraftState((current) =>
      updateHttpProxyUrlDraftState(current, effectiveHttpProxyUrl, draft)
    )
  }

  const updateHttpProxyBypassRulesDraft = (draft: string): void => {
    setHttpProxyBypassRulesDraftState((current) =>
      updateHttpProxyBypassRulesDraftState(current, effectiveBypassRules, draft)
    )
  }

  const commitHttpProxyUrl = async (): Promise<void> => {
    if (!proxyFieldsEditable) {
      return
    }
    const normalized = normalizeProxyUrl(httpProxyUrlDraft, { headless: !isLocalHost })
    if (!normalized.ok) {
      setHttpProxyUrlDraftState((current) =>
        setHttpProxyUrlDraftErrorState(current, effectiveHttpProxyUrl, normalized.code)
      )
      return
    }
    setHttpProxyUrlDraftState((current) =>
      updateHttpProxyUrlDraftState(current, effectiveHttpProxyUrl, normalized.value)
    )
    if (normalized.value !== effectiveHttpProxyUrl) {
      await updateProxyUrl(normalized.value)
    }
  }

  const commitHttpProxyBypassRules = async (): Promise<void> => {
    if (!proxyFieldsEditable) {
      return
    }
    const normalized = normalizeProxyBypassRules(httpProxyBypassRulesDraft)
    setHttpProxyBypassRulesDraftState((current) =>
      updateHttpProxyBypassRulesDraftState(current, effectiveBypassRules, normalized)
    )
    if (normalized !== effectiveBypassRules) {
      await updateBypassRules(normalized)
    }
  }

  useSaveBeforeWindowClose(httpProxyUrlDraft, async () => {
    if (httpProxyUrlDraft !== effectiveHttpProxyUrl) {
      await commitHttpProxyUrl()
    }
  })
  useSaveBeforeWindowClose(httpProxyBypassRulesDraft, async () => {
    if (httpProxyBypassRulesDraft !== effectiveBypassRules) {
      await commitHttpProxyBypassRules()
    }
  })

  return (
    <SearchableSetting
      title={t('auto.components.settings.AdvancedNetworkSettingsSection.c46cdbbd4e', 'Network')}
      description={t(
        'auto.components.settings.AdvancedNetworkSettingsSection.823e0f15b1',
        'Proxy URL for Orca network requests and local terminal children.'
      )}
      keywords={getAdvancedNetworkSearchEntries()[0]?.keywords}
      className="space-y-3 py-3"
    >
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0 space-y-0.5">
          <Label>
            {t('auto.components.settings.AdvancedNetworkSettingsSection.f8ec545b7c', 'HTTP proxy')}
          </Label>
          <p className="text-xs text-muted-foreground">{httpProxySummary}</p>
        </div>
      </div>

      <Collapsible
        ref={proxyRevealRef}
        open={proxyConfigExpanded}
        onOpenChange={setProxyConfigOpen}
      >
        <CollapsibleTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-ml-2 h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
          >
            {t(
              'auto.components.settings.AdvancedNetworkSettingsSection.configureProxy',
              'Configure proxy'
            )}
            <ChevronDown
              className={cn('size-3.5 transition-transform', proxyConfigExpanded && 'rotate-180')}
            />
          </Button>
        </CollapsibleTrigger>
        {/* Mounted while closed so a settings jump can find and reveal the proxy fields. */}
        <Collapse open={proxyConfigExpanded} keepMounted>
          <div className="mt-2 space-y-4 rounded-md border border-border/60 bg-muted/20 px-3 py-3">
            <div className="space-y-2">
              <Label htmlFor="settings-http-proxy-url">
                {t(
                  'auto.components.settings.AdvancedNetworkSettingsSection.f8ec545b7c',
                  'HTTP proxy'
                )}
              </Label>
              <Input
                id="settings-http-proxy-url"
                value={httpProxyUrlDraft}
                disabled={!proxyFieldsEditable}
                onChange={(e) => {
                  updateHttpProxyUrlDraft(e.target.value)
                }}
                onBlur={() => void commitHttpProxyUrl()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur()
                  }
                }}
                placeholder={t(
                  'auto.components.settings.AdvancedNetworkSettingsSection.476f302aca',
                  'http://proxy.example.com:8080'
                )}
                autoCapitalize="none"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={httpProxyUrlError ? true : undefined}
                className="font-mono text-xs"
              />
              {httpProxyUrlError ? (
                <p className="text-xs text-destructive">
                  {proxyUrlErrorText(httpProxyUrlError, t)}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {isLocalHost
                    ? t(
                        'auto.components.settings.AdvancedNetworkSettingsSection.0adfce9fa7',
                        'Supports http, https, socks, socks4, and socks5 URLs.'
                      )
                    : t(
                        'auto.components.settings.AdvancedNetworkSettingsSection.headlessHttpProxyHelp',
                        'Supports http and https URLs.'
                      )}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="settings-http-proxy-bypass-rules">
                {t(
                  'auto.components.settings.AdvancedNetworkSettingsSection.abbc3efa4a',
                  'Proxy bypass rules'
                )}
              </Label>
              <Textarea
                id="settings-http-proxy-bypass-rules"
                value={httpProxyBypassRulesDraft}
                disabled={!proxyFieldsEditable}
                onChange={(e) => updateHttpProxyBypassRulesDraft(e.target.value)}
                onBlur={() => void commitHttpProxyBypassRules()}
                placeholder={t(
                  'auto.components.settings.AdvancedNetworkSettingsSection.3e431564b5',
                  'localhost, 127.0.0.1, *.internal'
                )}
                autoCapitalize="none"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                rows={3}
                className="font-mono text-xs"
              />
              <p className="text-xs text-muted-foreground">
                {t(
                  'auto.components.settings.AdvancedNetworkSettingsSection.33ee3ca3af',
                  'Optional. Separate hosts with commas, semicolons, or new lines.'
                )}
              </p>
            </div>

            <div id={NODE_DIST_MIRROR_SETTINGS_TARGET_ID}>
              <NodeDistMirrorSettingField
                value={settings.nodeDistMirrorUrl}
                onCommit={(nodeDistMirrorUrl) => void updateSettings({ nodeDistMirrorUrl })}
              />
            </div>
          </div>
        </Collapse>
      </Collapsible>
    </SearchableSetting>
  )
}
