import type {
  AiVaultSort,
  AiVaultSortDirection
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import {
  aiVaultBrowseSortDirectionOptions,
  aiVaultBrowseSortMenu
} from '../scope/ai-vault-sort-options'
import { AiVaultSessionListBar, aiVaultSessionCountLabel } from './AiVaultSessionListBar'

function openSortMenu(frame: HTMLElement): void {
  frame
    .querySelector('button[aria-haspopup=menu]')
    ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
}

function browseSortBar(sort: AiVaultSort, direction: AiVaultSortDirection) {
  return defineFixture({
    width: 360,
    render: () => (
      <AiVaultSessionListBar
        label={aiVaultSessionCountLabel(12, 12)}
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
