// A key the page can name must reach its catalog, or that string falls back to English on the page.
import { describe, expect, it } from 'vitest'
import { catalogKeyFilter, scopeLocaleCatalog } from './mobile-web-locale-catalog-scope.mjs'

const CATALOG = {
  home: { title: 'Startseite', unused: 'Nie gezeigt' },
  settings: { notifications: { sound: 'Ton' } },
  items: { count_one: '{{count}} Eintrag', count_few: '{{count}} Einträge', count_other: 'viele' },
  rows: { done_one: 'eins', done_many: 'viele' },
  bots: { status: { idle: 'Bereit', busy: 'Beschäftigt' } }
}

function keepFor(literals, dynamicPrefixes = []) {
  return catalogKeyFilter({
    literals: new Set(literals),
    dynamicPrefixes: new Set(dynamicPrefixes)
  })
}

describe('scopeLocaleCatalog', () => {
  it('keeps named keys and drops groups no key survives in', () => {
    expect(scopeLocaleCatalog(CATALOG, keepFor(['home.title']))).toEqual({
      home: { title: 'Startseite' }
    })
  })

  it('keeps every plural form, locale-only ones too, when the base key is named', () => {
    expect(scopeLocaleCatalog(CATALOG, keepFor(['items.count']))).toEqual({
      items: CATALOG.items
    })
  })

  it('keeps the whole family when one plural form is named', () => {
    expect(scopeLocaleCatalog(CATALOG, keepFor(['rows.done_one']))).toEqual({ rows: CATALOG.rows })
  })

  it('keeps keys under a dynamic `t(`prefix.${…}`)` head', () => {
    expect(scopeLocaleCatalog(CATALOG, keepFor([], ['bots.status.']))).toEqual({
      bots: CATALOG.bots
    })
  })
})
