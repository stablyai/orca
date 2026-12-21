export const MARKDOWN_PREVIEW_PRELOAD = Symbol('markdown-preview-preload')

export type MarkdownPreviewPreload = {
  settle: (accepted: boolean) => void
  take: () => Promise<string | null> | undefined
}

export function stageMarkdownPreviewContent(content: string): MarkdownPreviewPreload {
  let value: string | null = content
  let resolve: ((value: string | null) => void) | undefined
  let pending: Promise<string | null> | undefined = new Promise((done) => {
    resolve = done
  })
  let settled = false
  return {
    settle(accepted) {
      if (settled) {
        return
      }
      settled = true
      resolve?.(accepted ? value : null)
      resolve = undefined
      value = null
      if (!accepted) {
        pending = undefined
      }
    },
    take() {
      const result = pending
      pending = undefined
      return result
    }
  }
}

export function takeMarkdownPreviewContent(file: {
  mode: string
  markdownPreviewDiskOnly?: boolean
  [MARKDOWN_PREVIEW_PRELOAD]?: MarkdownPreviewPreload
}): Promise<string | null> | undefined {
  return file.mode === 'markdown-preview' && file.markdownPreviewDiskOnly === true
    ? file[MARKDOWN_PREVIEW_PRELOAD]?.take()
    : undefined
}
