// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { TerminalInteractionSection } from './TerminalInteractionSection'

function visibleRowTitles(query: string): string[] {
  useAppStore.setState({ settingsSearchQuery: query })
  render(
    <TerminalInteractionSection
      settings={getDefaultSettings('/tmp')}
      updateSettings={() => {}}
      searchQuery={query}
    />
  )
  return [...document.querySelectorAll('[data-settings-search-title]')].map(
    (row) => row.getAttribute('data-settings-search-title') ?? ''
  )
}

// Rows must filter on the same keywords as the global result that brought the user here.
describe('TerminalInteractionSection row search', () => {
  afterEach(async () => {
    cleanup()
    await setRendererUiLanguage('en')
  })

  it('shows a row found by a keyword that only its zh-Hant translation contains', async () => {
    await setRendererUiLanguage('zh-Hant')
    expect(visibleRowTitles('作用中')).toContain('焦點跟隨滑鼠')
  })
})
