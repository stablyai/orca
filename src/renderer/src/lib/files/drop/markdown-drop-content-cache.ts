import type { MarkdownDropReadScope } from '../../../../../shared/document-preview/doc-preview-file-access'

const initialContents = new Map<string, { content: string; path: string }>()

export function seedMarkdownDropContent(
  scope: MarkdownDropReadScope,
  content: string,
  path: string
): void {
  initialContents.set(JSON.stringify(scope), { content, path })
  if (initialContents.size > 48) {
    const first = initialContents.keys().next().value
    if (first !== undefined) {
      initialContents.delete(first)
    }
  }
}

export function discardMarkdownDropContent(scope: MarkdownDropReadScope): void {
  initialContents.delete(JSON.stringify(scope))
}

export function takeMarkdownDropContent(
  scope: MarkdownDropReadScope,
  path: string
): string | undefined {
  const key = JSON.stringify(scope)
  const content = initialContents.get(key)
  initialContents.delete(key)
  return content?.path === path ? content.content : undefined
}
