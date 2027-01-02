import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import {
  joinComputerTreeText,
  parseComputerTreeText,
  type ComputerTreeElement
} from '#shared/computer/computer-use-tree-text'

type ComputerTreeQuery = {
  query?: string
  maxElements?: number
}

// Runs in the CLI over the rendered tree, so it works against every runtime version and provider.
export function queryComputerTreeText(treeText: string, options: ComputerTreeQuery): string {
  const { header, elements, footer } = parseComputerTreeText(treeText)
  const candidates = options.query
    ? computerTreeElementsMatching(elements, options.query)
    : elements
  const shown =
    options.maxElements === undefined ? candidates : candidates.slice(0, options.maxElements)
  const shownSet = new Set(shown)
  const keep = withAncestors(elements, shownSet)
  const body = elements.flatMap((element) =>
    !keep.has(element) ? [] : shownSet.has(element) ? element.lines : element.lines.slice(0, 1)
  )
  const note = options.query
    ? candidates.length === 0
      ? `No elements match "${options.query}".`
      : `${candidates.length} of ${elements.length} elements match "${options.query}"; showing ${shown.length === candidates.length ? 'them' : `the first ${shown.length}`} with their ancestors.`
    : shown.length < elements.length
      ? `Showing the first ${shown.length} of ${elements.length} elements.`
      : null
  return joinComputerTreeText(header, note ? [note, ...body] : body, footer)
}

// Case-insensitive, like --query, over each element's line without its index.
export function computerTreeElementsMatching(
  elements: ComputerTreeElement[],
  query: string
): ComputerTreeElement[] {
  const searchWords = toSearchWords(query)
  if (searchWords.length === 0) {
    return elements
  }
  return elements.filter((element) => {
    const text = foldSearchText(elementText(element))
    return searchWords.every((word) => includesComposedSearchText(text, word))
  })
}

// For hosts without `disabledElementIndexes`. Traits follow a role that may hold parentheses
// (`12 button (selected, disabled) Save`), so a label reading `(disabled)` also matches.
const DISABLED_TRAIT =
  /\((?:(?:selected|expanded|settable), )*disabled(?:, (?:selected|expanded|settable))*\)/u

export function isComputerTreeElementDisabled(
  element: ComputerTreeElement,
  disabledIndexes?: ReadonlySet<number>
): boolean {
  return disabledIndexes
    ? disabledIndexes.has(element.index)
    : DISABLED_TRAIT.test(element.lines[0])
}

function elementText(element: ComputerTreeElement): string {
  return element.lines[0].trimStart().replace(/^\d+ ?/u, '')
}

function withAncestors(
  elements: ComputerTreeElement[],
  shown: Set<ComputerTreeElement>
): Set<ComputerTreeElement> {
  const keep = new Set<ComputerTreeElement>()
  const path: (ComputerTreeElement | undefined)[] = []
  for (const element of elements) {
    path.length = Math.min(path.length, element.depth)
    if (shown.has(element)) {
      for (const ancestor of path) {
        if (ancestor) {
          keep.add(ancestor)
        }
      }
      keep.add(element)
    }
    path[element.depth] = element
  }
  return keep
}
