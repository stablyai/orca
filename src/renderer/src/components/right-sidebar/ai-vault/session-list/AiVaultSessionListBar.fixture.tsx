import type { AiVaultSort, AiVaultSortDirection } from '#shared/ai-vault/contracts/ai-vault-types'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import {
  aiVaultBrowseSortDirectionOptions,
  aiVaultBrowseSortMenu
} from '../scope/ai-vault-sort-options'
import { AiVaultSessionListBar } from './AiVaultSessionListBar'

function openSortMenu(frame: HTMLElement): void {
  frame
    .querySelectorAll('button[aria-haspopup=menu]')
    .item(1)
    ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
}

function browseSortBar(sort: AiVaultSort, direction: AiVaultSortDirection) {
  return defineFixture({
    width: 360,
    render: () => (
      <AiVaultSessionListBar
        counts={{ all: 12, main: 10, subagents: 2 }}
        loaded={12}
        sessionKind="all"
        onSessionKindChange={() => {}}
        value={sort}
        menu={aiVaultBrowseSortMenu()}
        onChange={() => {}}
        direction={{
          value: direction,
          options: aiVaultBrowseSortDirectionOptions(sort),
          onChange: () => {}
        }}
      />
    ),
    interact: openSortMenu
  })
}

export const browseSortOpen = browseSortBar('updated', 'desc')
export const nameSortOpen = browseSortBar('name', 'asc')
