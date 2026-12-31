import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { AccountQuery, useAccountFilter } from './account-filter'

it('matches Turkish dotted and dotless I spellings in account names', () => {
  function Probe(): React.JSX.Element {
    const { match } = useAccountFilter()
    return createElement('output', { 'data-match': String(match('IŞIK')) })
  }

  const markup = renderToStaticMarkup(
    createElement(AccountQuery.Provider, { value: 'ışık' }, createElement(Probe))
  )
  expect(markup).toContain('data-match="true"')
})
