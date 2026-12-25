import { defineFixture } from '../../component-fixtures/component-fixture'
import { GitHubMarkdownComposer } from './GitHubMarkdownComposer'

const composer = (value: string) => (
  <GitHubMarkdownComposer value={value} onChange={() => {}} placeholder="Add a description" />
)

/** Footnotes would be rewritten by the rich editor, so the body opens as Markdown source. */
export const footnoteBody = defineFixture({
  width: 640,
  render: () => composer('The cache is bounded[^1].\n\n[^1]: See the LRU design doc.')
})

export const plainBody = defineFixture({
  width: 640,
  render: () => composer('Moves the cache behind a **bounded** LRU so long sessions stop growing.')
})
