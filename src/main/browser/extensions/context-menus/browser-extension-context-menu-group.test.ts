import { expect, it } from 'vitest'
import { arrangeExtensionContextMenuGroup } from './browser-extension-context-menu-target'
import type { BrowserExtensionContextMenuItem } from '../../../../shared/browser/extensions/browser-extension-context-menu-types'

function item(type: BrowserExtensionContextMenuItem['type']): BrowserExtensionContextMenuItem {
  return { key: '"only"', title: 'Only', type, checked: false, enabled: true, children: [] }
}

it('puts a lone checkbox or radio item under the extension name, like Chrome', () => {
  for (const type of ['checkbox', 'radio'] as const) {
    expect(arrangeExtensionContextMenuGroup('ext', 'Helper', [item(type)])?.items).toEqual([
      {
        key: '',
        title: 'Helper',
        type: 'normal',
        checked: false,
        enabled: true,
        children: [item(type)]
      }
    ])
  }
  expect(arrangeExtensionContextMenuGroup('ext', 'Helper', [item('normal')])?.items).toEqual([
    item('normal')
  ])
})
