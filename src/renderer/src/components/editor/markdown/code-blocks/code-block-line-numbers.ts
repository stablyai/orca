import { countLinesLikeSplit } from '../../../../../../shared/source-control/diff/large-diff-render-limit'

/** One string for the code-block gutter: CSS draws it, so numbers stay out of copy, search and selection. */
export function formatCodeBlockLineNumbers(code: string): string {
  return Array.from({ length: countLinesLikeSplit(code) }, (_, index) => index + 1).join('\n')
}
