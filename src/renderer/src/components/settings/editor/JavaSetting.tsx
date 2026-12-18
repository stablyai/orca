import { useState, useEffect, useCallback, useRef } from 'react'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { Button } from '../../ui/button'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { useTranslate, type Translate } from '@/i18n/use-translate'

export function getJavaSearchEntry(t: Translate = translate) {
  return {
    title: t('settings.java.title', 'Languages · Java (JDT LS)'),
    description: t(
      'settings.java.trust',
      'Enable completion, diagnostics and quick fixes for one trusted local project. Gradle and Maven imports can execute project code. Requires jdtls.'
    ),
    keywords: translateSearchKeyword(
      'settings.java.keyword',
      'autocomplete',
      { aliases: ['java', 'jdtls', 'lsp', 'jdk'] },
      t
    )
  }
}

export function JavaSetting(): React.JSX.Element | null {
  const t = useTranslate()
  const [root, setRoot] = useState('')
  const [error, setError] = useState('')
  const api = window.api?.app?.java
  const subscribe = window.api?.app?.onJava
  const revision = useRef(0)
  const entry = getJavaSearchEntry(t)
  const update = useCallback(
    async (method: 'status' | 'choose' | 'disable') => {
      if (!api) {
        return
      }
      const request = ++revision.current
      try {
        const result = await api({ method })
        if (request !== revision.current || result.root === undefined) {
          return
        }
        setRoot(result.root)
        setError('')
      } catch (e) {
        if (request === revision.current) {
          setError(String(e))
        }
      }
    },
    [api]
  )
  useEffect(() => {
    const unsubscribe = subscribe?.((event) => {
      if ('refresh' in event) {
        void update('status')
      }
    })
    void update('status')
    return unsubscribe
  }, [update, subscribe])
  if (!api) {
    return null
  }
  return (
    <SearchableSetting id={GENERAL_SETTING_ANCHORS.java} {...entry}>
      <SettingsRow
        label={entry.title}
        description={entry.description}
        note={
          <>
            {root && <code className="break-all text-xs">{root}</code>}
            {error && <span role="alert">{error}</span>}
          </>
        }
        control={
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
        }
      />
    </SearchableSetting>
  )
}
