import { type } from './mobile-theme'
import { useSystemTextScale } from './use-system-text-scale'

/** A row title's first line as drawn: a mark centred in this height stays level with it at any text size. */
export function useTitleLine(): { height: number } {
  return { height: type.rowTitle.lineHeight * useSystemTextScale() }
}
