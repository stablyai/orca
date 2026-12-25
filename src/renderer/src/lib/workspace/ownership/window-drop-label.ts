import {
  WINDOW_DROP_LABEL_MAX_CHARS,
  type WindowDropLabel
} from '../../../../../shared/window-ownership/window-ownership-contracts'

/** One dragged thing is named, cut to length; several are only counted. */
export function windowDropLabel(
  count: number,
  of: 'bots' | 'workspaces' | 'items',
  firstName: string | undefined
): WindowDropLabel | undefined {
  if (count > 1) {
    return { kind: 'count', of, count }
  }
  const name = firstName?.trim()
  if (!name) {
    return undefined
  }
  if (name.length <= WINDOW_DROP_LABEL_MAX_CHARS) {
    return { kind: 'name', name }
  }
  // A cut through a surrogate pair would leave a broken character before the ellipsis.
  const cut = name.slice(0, WINDOW_DROP_LABEL_MAX_CHARS - 1).replace(/[\uD800-\uDBFF]$/, '')
  return { kind: 'name', name: `${cut.trimEnd()}…` }
}
