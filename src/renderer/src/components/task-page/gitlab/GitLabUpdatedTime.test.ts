// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { getIntlLocale } from '@/i18n/i18n'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { GitLabUpdatedTime } from './GitLabUpdatedTime'

it('includes the exact update time in the row text for keyboard and screen-reader access', () => {
  const at = '2026-12-29T18:30:00.000Z'
  const timestamp = Date.parse(at)
  const exactTime = uiDateTimeFormat(
    { dateStyle: 'medium', timeStyle: 'long' },
    getIntlLocale()
  ).format(timestamp)

  render(createElement(TooltipProvider, null, createElement(GitLabUpdatedTime, { at })))

  expect(screen.getByText(exactTime).classList.contains('sr-only')).toBe(true)
})
