import { expect, it } from 'vitest'
import { keepPlacedTabUrl, placedTabStart } from './placed-tab-page'

const tab = { worktreeId: 'worktree', tabId: 'tab', hostUrl: 'https://a.test/' }

it("reopens a page from the phone's network there, and never through the host", () => {
  keepPlacedTabUrl('host', tab, 'hidden', { url: 'https://home.test/', network: 'phone' })
  expect(placedTabStart('host', tab, undefined, 'host')).toEqual({
    url: 'https://home.test/',
    network: 'phone'
  })
  expect(placedTabStart('host', tab, 'host', 'phone')).toEqual({
    url: 'https://a.test/',
    network: 'host'
  })
})

it("keeps a page browsed through the host off the phone's network until the user picks it", () => {
  const hostTab = { ...tab, tabId: 'host tab' }
  keepPlacedTabUrl('host', hostTab, 'hidden', { url: 'https://internal.test/', network: 'host' })
  expect(placedTabStart('host', hostTab, undefined, 'phone')).toEqual({
    url: 'https://internal.test/',
    network: 'host'
  })
})
