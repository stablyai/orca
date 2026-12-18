import { useState, useEffect, useCallback } from 'react'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { Button } from '../../ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function JavaSetting(): React.JSX.Element | null {
  const t = useTranslate()
  const [root, setRoot] = useState('')
  const [error, setError] = useState('')
  const api = window.api?.app?.java
  const update = useCallback(
    async (method: 'status' | 'choose' | 'disable') => {
      if (!api) {
        return
      }
      try {
        const result = await api({ method })
        setRoot(result.root ?? '')
        setError('')
      } catch (e) {
        setError(String(e))
      }
    },
    [api]
  )
  useEffect(() => {
    void update('status')
  }, [update])
  if (!api) {
    return null
  }
  return (
    <SearchableSetting
      title={t('settings.java.title', 'Languages · Java (JDT LS)')}
      description={t(
        'settings.java.trust',
        'Enable completion, diagnostics and quick fixes for one trusted local project. Gradle and Maven imports can execute project code. Requires jdtls.'
      )}
    >
      <div className="flex flex-col items-start gap-2">
        {root && <code className="break-all text-xs">{root}</code>}
        {error && <span role="alert">{error}</span>}
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void update('choose')}>
            {t('settings.java.choose', 'Choose trusted folder')}
          </Button>
          {root && (
            <Button size="sm" variant="outline" onClick={() => void update('disable')}>
              {t('settings.java.off', 'Disable')}
            </Button>
          )}
        </div>
      </div>
    </SearchableSetting>
  )
}
