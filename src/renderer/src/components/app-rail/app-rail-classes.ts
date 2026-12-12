import type { AppRailOrientation } from './AppRailFrame'

/** Toolbar row: vertical columns budget slots; a horizontal band scrolls instead. */
export function railToolbarClassName(orientation: AppRailOrientation): string {
  return orientation === 'horizontal'
    ? 'flex min-h-0 w-full flex-row items-center justify-between gap-3 overflow-x-auto px-2 py-1'
    : 'flex min-h-0 flex-1 flex-col items-center justify-between overflow-hidden pt-2 pb-1'
}

/** Icon groups keep their gap in both axes. */
export function railGroupClassName(orientation: AppRailOrientation): string {
  return orientation === 'horizontal'
    ? 'flex flex-row items-center gap-3.5'
    : 'flex flex-col items-center gap-3.5'
}
