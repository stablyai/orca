import type React from 'react'
import { useState } from 'react'
import {
  normalizeProxyCaPath,
  PROXY_CA_PATH_FAILURE_COPY,
  type ProxyCaPathFailureCode
} from '../../../../../../shared/network/network-proxy'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

type ProxyCaPathDraft = {
  source: string
  text: string
  error: ProxyCaPathFailureCode | null
}

function proxyCaPathErrorText(code: ProxyCaPathFailureCode, t: Translate = translate): string {
  switch (code) {
    case 'tooLong':
      return t('settings.network.proxyCaPathErrors.tooLong', PROXY_CA_PATH_FAILURE_COPY.tooLong)
    case 'notAbsolute':
      return t(
        'settings.network.proxyCaPathErrors.notAbsolute',
        PROXY_CA_PATH_FAILURE_COPY.notAbsolute
      )
    case 'invalidCharacters':
      return t(
        'settings.network.proxyCaPathErrors.invalidCharacters',
        PROXY_CA_PATH_FAILURE_COPY.invalidCharacters
      )
  }
}

type ProxyCaPathSettingFieldProps = {
  value: string | undefined
  onCommit: (value: string) => void
}

/** Optional absolute PEM CA bundle path trusted only for proxied Orca connections and remote browser routes. */
export function ProxyCaPathSettingField({
  value,
  onCommit
}: ProxyCaPathSettingFieldProps): React.JSX.Element {
  const t = useTranslate()
  const source = value ?? ''
  const [draft, setDraft] = useState<ProxyCaPathDraft>({ source, text: source, error: null })
  // Store reconciliation so returning source values cannot revive an obsolete draft.
  const current: ProxyCaPathDraft =
    draft.source === source ? draft : { source, text: source, error: null }
  if (current !== draft) {
    setDraft(current)
  }

  const commit = (): void => {
    const normalized = normalizeProxyCaPath(current.text)
    if (!normalized.ok) {
      setDraft({ ...current, error: normalized.code })
      return
    }
    setDraft({ source, text: normalized.value, error: null })
    if (normalized.value !== source) {
      onCommit(normalized.value)
    }
  }

  const clear = (): void => {
    setDraft({ source, text: '', error: null })
    if (source !== '') {
      onCommit('')
    }
  }

  return (
    <div className="space-y-2">
      <Label htmlFor="settings-http-proxy-ca-path">
        {t(
          'auto.components.settings.AdvancedNetworkSettingsSection.proxyCaPathLabel',
          'Proxy CA Certificate'
        )}
      </Label>
      <div className="flex items-center gap-2">
        <Input
          id="settings-http-proxy-ca-path"
          value={current.text}
          onChange={(e) => setDraft({ ...current, text: e.target.value, error: null })}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.currentTarget.blur()
            }
          }}
          placeholder={t(
            'auto.components.settings.AdvancedNetworkSettingsSection.proxyCaPathPlaceholder',
            '/etc/ssl/certs/corporate-proxy-ca.pem'
          )}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={current.error ? true : undefined}
          className="font-mono text-xs"
        />
        {(current.text.length > 0 || source.length > 0) && (
          <Button type="button" variant="outline" size="sm" onClick={clear}>
            {t('auto.components.settings.AdvancedNetworkSettingsSection.proxyCaPathClear', 'Clear')}
          </Button>
        )}
      </div>
      {current.error ? (
        <p className="text-xs text-destructive">{proxyCaPathErrorText(current.error, t)}</p>
      ) : (
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.AdvancedNetworkSettingsSection.proxyCaPathDescription',
            'Optional. Absolute path to a PEM CA bundle trusted only for proxied Orca traffic, remote browser routes, and proxied agents. Clear to remove trust; restart Orca if a host already failed verification.'
          )}
        </p>
      )}
    </div>
  )
}
