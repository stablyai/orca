import type React from 'react'
import { useRef, useState } from 'react'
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

const ERROR_ID = 'settings-http-proxy-ca-path-error'
const DESCRIPTION_ID = 'settings-http-proxy-ca-path-description'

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
  // Why: a commit can still be in flight when the next commit or Clear runs, so `source` may lag the saved value.
  const lastCommitted = useRef(source)

  const commit = (): void => {
    const normalized = normalizeProxyCaPath(current.text)
    if (!normalized.ok) {
      setDraft({ ...current, error: normalized.code })
      return
    }
    setDraft({ source, text: normalized.value, error: null })
    if (normalized.value !== source || normalized.value !== lastCommitted.current) {
      lastCommitted.current = normalized.value
      onCommit(normalized.value)
    }
  }

  const clear = (): void => {
    setDraft({ source, text: '', error: null })
    if (source !== '' || lastCommitted.current !== '') {
      lastCommitted.current = ''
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
          aria-describedby={current.error ? ERROR_ID : DESCRIPTION_ID}
          className="font-mono text-xs"
        />
        {(current.text.length > 0 || source.length > 0) && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            // Keep focus in the input so clicking Clear does not first blur-commit the typed path.
            onMouseDown={(e) => e.preventDefault()}
            onClick={clear}
          >
            {t('auto.components.settings.AdvancedNetworkSettingsSection.proxyCaPathClear', 'Clear')}
          </Button>
        )}
      </div>
      {current.error ? (
        <p id={ERROR_ID} className="text-xs text-destructive">
          {proxyCaPathErrorText(current.error, t)}
        </p>
      ) : (
        <p id={DESCRIPTION_ID} className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.AdvancedNetworkSettingsSection.proxyCaPathDescription',
            'Optional. Absolute path to a PEM CA bundle trusted for proxied Orca traffic and remote browser routes. Agents Orca starts while a proxy is set trust it for all their connections, bypassed hosts included. Restart Orca after changing the CA, proxy URL, or bypass rules if a host was already visited.'
          )}
        </p>
      )}
    </div>
  )
}
