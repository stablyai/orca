import { expect, it, vi } from 'vitest'

vi.mock('../tabs-and-windows/browser-extension-tab-model', () => ({
  describeBrowserExtensionTab: (_extension: unknown, entry: { contents: { id: number } }) => ({
    id: entry.contents.id
  }),
  requireCallerTab: (_caller: unknown, id: number) => ({ contents: { id } })
}))

import type { BrowserExtensionCaller } from '../api-runtime/browser-extension-namespace-registry'
import { tabsPageMethods } from './tabs-page-methods'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: move reads only the caller's extension, which the mocked tab model ignores.
const caller = { extension: { id: 'a'.repeat(32) } } as unknown as BrowserExtensionCaller

it('returns one Tab for a one-id array and an array only for several ids, as Chrome does', () => {
  expect(tabsPageMethods.move.invoke(caller, [[5], { index: 0 }])).toEqual({ id: 5 })
  expect(tabsPageMethods.move.invoke(caller, [[5, 6], { index: 0 }])).toEqual([
    { id: 5 },
    { id: 6 }
  ])
})
