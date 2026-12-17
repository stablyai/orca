import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { Panel, panelWidth, type Scenario } from './source-control-header-fixture-panel'

// The commits menu at the 280 and 350 sidebar widths, with room below for the open menu.
const MENU_ROOM = 'pb-[380px]'
function openScopeMenu(frame: HTMLElement): void {
  frame
    .querySelector('[data-testid="source-control-change-scope-trigger"]')
    ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
}
function scrollMenuList(frame: HTMLElement): void {
  openScopeMenu(frame)
  window.setTimeout(() => {
    const list = document.querySelector<HTMLElement>(
      '[data-testid="source-control-change-scope-menu"] .overflow-y-auto'
    )
    if (list) {
      list.scrollTop = (list.scrollHeight - list.clientHeight) / 2
    }
  }, 50)
}
function typeCommitFilter(query: string) {
  return (frame: HTMLElement): void => {
    openScopeMenu(frame)
    window.setTimeout(() => {
      const input = document.querySelector<HTMLInputElement>(
        '[data-testid="source-control-change-scope-menu"] input'
      )
      if (!input) {
        return
      }
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, query)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }, 50)
  }
}
function scopeFixture(width: number, scenario: Scenario, interact?: (frame: HTMLElement) => void) {
  return defineFixture({
    width: panelWidth(width),
    render: () => (
      <div className={interact ? MENU_ROOM : undefined}>
        <Panel sections review="create" {...scenario} />
      </div>
    ),
    interact
  })
}
function atSidebarWidths(scenario: Scenario, interact?: (frame: HTMLElement) => void) {
  return [scopeFixture(280, scenario, interact), scopeFixture(350, scenario, interact)]
}
const BEHIND = { behind: 45 }
export const [closed280, closed350] = atSidebarWidths(BEHIND)
export const [menuOpen280, menuOpen350] = atSidebarWidths(BEHIND, openScopeMenu)
export const [picked280, picked350] = atSidebarWidths({ ...BEHIND, picked: 1 })
export const [pickedMenuOpen280, pickedMenuOpen350] = atSidebarWidths(
  { ...BEHIND, picked: 1 },
  openScopeMenu
)
export const [noCommits280, noCommits350] = atSidebarWidths(
  { ...BEHIND, commits: 0 },
  openScopeMenu
)
export const [oneCommit280, oneCommit350] = atSidebarWidths(
  { ...BEHIND, commits: 1 },
  openScopeMenu
)
export const [filtered280, filtered350] = atSidebarWidths(
  { ...BEHIND, commits: 24 },
  typeCommitFilter('card')
)
export const [fullPage280, fullPage350] = atSidebarWidths(
  { behind: 2, commits: 50 },
  scrollMenuList
)
export const [noBase280, noBase350] = atSidebarWidths({ noBase: true }, openScopeMenu)
export const [detached280, detached350] = atSidebarWidths(
  { detached: true, review: null, behind: 2 },
  openScopeMenu
)
export const [customBase280, customBase350] = atSidebarWidths({ customBase: true, behind: 6 })
export const [historyLoading280, historyLoading350] = atSidebarWidths(
  { ...BEHIND, history: 'loading' },
  openScopeMenu
)
export const [historyError280, historyError350] = atSidebarWidths(
  { ...BEHIND, history: 'error' },
  openScopeMenu
)
export const [historyLoads280, historyLoads350] = atSidebarWidths(
  { ...BEHIND, commits: 8, history: { loadsAfterMs: 600 } },
  openScopeMenu
)
