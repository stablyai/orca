import { useState } from 'react'
import { Globe } from 'lucide-react'
import { toast } from 'sonner'
import type { Project } from '#shared/project/project-types'
import {
  normalizeProjectProxySettings,
  type NormalizeProjectProxySettingsResult
} from '#shared/network/project-proxy'
import { PROXY_URL_FAILURE_COPY, type ProxyUrlFailureCode } from '#shared/network/network-proxy'
import { errorMessage } from '#shared/errors/error-message'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Textarea } from '@/components/ui/textarea'
import { HostCombobox } from '@/components/host-picker/HostCombobox'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { SearchableSetting } from '@/components/settings/section-layout/SearchableSetting'
import { getProjectProxySearchEntry } from './project-configuration-search-entries'
import { useProjectProxyState } from './use-project-proxy-state'

type ProjectProxySectionProps = {
  project: Project | null
  forceVisible?: boolean
}

function proxyUrlErrorText(code: ProxyUrlFailureCode, t: Translate): string {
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
    case 'missingHost':
      return t('settings.network.proxyUrlErrors.missingHost', PROXY_URL_FAILURE_COPY.missingHost)
  }
}

export function ProjectProxySection({
  project,
  forceVisible = false
}: ProjectProxySectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const state = useProjectProxyState(project)
  const [urlError, setUrlError] = useState<ProxyUrlFailureCode | null>(null)

  if (!project) {
    return null
  }

  const searchEntry = getProjectProxySearchEntry(t)
  const { title: sectionTitle } = searchEntry
  const showHostPicker = state.targets.length > 1 || Boolean(state.activeTarget?.isRemote)
  const savedUrl = state.saved?.httpProxyUrl ?? ''
  const savedBypass = state.saved?.httpProxyBypassRules ?? ''
  const dirty = state.urlDraft !== savedUrl || state.bypassDraft !== savedBypass

  const persist = async (input: {
    httpProxyUrl: string
    httpProxyBypassRules: string
  }): Promise<void> => {
    try {
      const result = await state.save(input)
      if (result === null) {
        return
      }
      setUrlError(null)
      toast.success(
        result.settings
          ? t('settings.project.proxy.saved', 'Project proxy saved.')
          : t('settings.project.proxy.cleared', 'Project now uses the global proxy.')
      )
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  const handleSave = (): void => {
    const normalized: NormalizeProjectProxySettingsResult = normalizeProjectProxySettings({
      httpProxyUrl: state.urlDraft,
      httpProxyBypassRules: state.bypassDraft
    })
    if (!normalized.ok) {
      setUrlError(normalized.code)
      return
    }
    void persist({
      httpProxyUrl: normalized.settings.httpProxyUrl,
      httpProxyBypassRules: normalized.settings.httpProxyBypassRules
    })
  }

  const handleClear = (): void => {
    setUrlError(null)
    void persist({ httpProxyUrl: '', httpProxyBypassRules: '' })
  }

  return (
    <SearchableSetting {...searchEntry} forceVisible={forceVisible}>
      <SettingsGroup
        title={
          <span className="inline-flex items-center gap-2">
            <Globe className="size-4 text-muted-foreground" />
            {sectionTitle}
          </span>
        }
        description={t(
          'settings.project.proxy.description',
          'Outbound proxy for this project on the selected host. Leave blank to inherit the global proxy.'
        )}
        wrapAction
        action={
          showHostPicker ? (
            <div className="w-44">
              <HostCombobox
                value={state.activeHostId}
                options={state.targets}
                onChange={(nextId) => {
                  setUrlError(null)
                  state.switchHost(nextId)
                }}
                ariaLabel={t('settings.project.proxy.targetHost', 'Proxy host')}
              />
            </div>
          ) : null
        }
      >
        {state.hostUnsupported ? (
          <div data-settings-row="" className="py-6 text-center text-xs text-muted-foreground">
            {t(
              'settings.project.proxy.hostUnsupported',
              'Update Orca on {{host}} to configure a proxy there.',
              { host: state.activeHostLabel }
            )}
          </div>
        ) : state.loading ? (
          <div
            data-settings-row=""
            className="flex items-center gap-2 py-6 text-xs text-muted-foreground"
          >
            <LoadingSpinner className="size-3.5" />
            {t('settings.project.proxy.loading', 'Loading project proxy…')}
          </div>
        ) : state.loadError ? (
          <div data-settings-row="" className="flex flex-col items-start gap-2 py-4">
            <p className="text-xs text-destructive">{state.loadError}</p>
            <Button type="button" size="xs" variant="outline" onClick={() => void state.reload()}>
              {t('settings.project.proxy.retry', 'Retry')}
            </Button>
          </div>
        ) : (
          <>
            <div data-settings-row="" className="space-y-2 py-3.5">
              <Label htmlFor="project-proxy-url" className="text-sm font-semibold">
                {t('settings.project.proxy.urlLabel', 'Proxy URL')}
              </Label>
              <Input
                id="project-proxy-url"
                value={state.urlDraft}
                onChange={(e) => {
                  state.setUrlDraft(e.target.value)
                  if (urlError) {
                    setUrlError(null)
                  }
                  if (state.saveError) {
                    state.setSaveError(null)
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
                aria-invalid={urlError ? true : undefined}
                className="font-mono text-xs"
              />
              {urlError ? (
                <p className="text-xs text-destructive">{proxyUrlErrorText(urlError, t)}</p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {t(
                    'settings.project.proxy.urlHint',
                    'Supports http, https, socks, socks4, and socks5 URLs. Leave blank to use the global proxy.'
                  )}
                </p>
              )}
            </div>

            <div data-settings-row="" className="space-y-2 py-3.5">
              <Label htmlFor="project-proxy-bypass-rules" className="text-sm font-semibold">
                {t('settings.project.proxy.bypassLabel', 'Proxy bypass rules')}
              </Label>
              <Textarea
                id="project-proxy-bypass-rules"
                value={state.bypassDraft}
                onChange={(e) => state.setBypassDraft(e.target.value)}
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
                  'settings.project.proxy.bypassHint',
                  'Optional. Separate hosts with commas, semicolons, or new lines.'
                )}
              </p>
            </div>

            {state.saveError ? (
              <div data-settings-row="" className="py-2.5 text-xs text-destructive">
                {state.saveError}
              </div>
            ) : null}

            <div data-settings-row="" className="flex flex-wrap items-center gap-2 py-3">
              <Button
                type="button"
                size="sm"
                disabled={state.saving || !dirty}
                onClick={handleSave}
              >
                {state.saving ? <LoadingSpinner className="size-3.5" /> : null}
                {t('settings.project.proxy.save', 'Save')}
              </Button>
              {state.saved ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={state.saving}
                  onClick={handleClear}
                >
                  {t('settings.project.proxy.useGlobal', 'Use global proxy')}
                </Button>
              ) : null}
              <span className="text-xs text-muted-foreground">
                {state.saved
                  ? t('settings.project.proxy.activeOn', 'Project proxy active on {{host}}', {
                      host: state.activeHostLabel
                    })
                  : t('settings.project.proxy.inherits', 'Using the global proxy on {{host}}', {
                      host: state.activeHostLabel
                    })}
              </span>
            </div>
          </>
        )}
      </SettingsGroup>
    </SearchableSetting>
  )
}
