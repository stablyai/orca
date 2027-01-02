import type { RefObject } from 'react'

/** Page only (sheet-top-fade.web.ts): React Native has no mask to fade a scroller with. */
export function useSheetTopFade(_scrollRef: RefObject<unknown>, _enabled: boolean): void {}

export function SheetTopFade(_props: { list: RefObject<unknown> }): null {
  return null
}
