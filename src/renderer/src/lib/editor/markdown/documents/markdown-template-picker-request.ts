import type { MarkdownDocumentTemplate } from './markdown-document-templates'

export type MarkdownTemplateSelection =
  | { type: 'blank' }
  | { type: 'template'; template: MarkdownDocumentTemplate }
  | { type: 'cancel' }

export type MarkdownTemplatePickerMode = 'create' | 'insert'

export type MarkdownTemplatePickerRequest = {
  id: string
  mode: MarkdownTemplatePickerMode
  templates: MarkdownDocumentTemplate[]
  resolve: (selection: MarkdownTemplateSelection) => void
}

type MarkdownTemplatePickerListener = (request: MarkdownTemplatePickerRequest) => void

let listener: MarkdownTemplatePickerListener | null = null
let nextRequestId = 0

function once<T extends unknown[]>(fn: (...args: T) => void): (...args: T) => void {
  let called = false
  return (...args: T) => {
    if (called) {
      return
    }
    called = true
    fn(...args)
  }
}

export function subscribeMarkdownTemplatePicker(
  nextListener: MarkdownTemplatePickerListener
): () => void {
  listener = nextListener
  return () => {
    if (listener === nextListener) {
      listener = null
    }
  }
}

export function requestMarkdownTemplateSelection(
  templates: MarkdownDocumentTemplate[],
  options?: { mode?: MarkdownTemplatePickerMode }
): Promise<MarkdownTemplateSelection> {
  const mode = options?.mode ?? 'create'
  if (templates.length === 0 || !listener) {
    return Promise.resolve(mode === 'insert' ? { type: 'cancel' } : { type: 'blank' })
  }

  return new Promise((resolve) => {
    listener?.({
      id: `markdown-template-${nextRequestId}`,
      mode,
      templates,
      resolve: once(resolve)
    })
    nextRequestId += 1
  })
}
