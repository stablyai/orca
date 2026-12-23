import { useSyncExternalStore } from 'react'
import { layoutFrameWorkspace } from '@/runtime/workspace-layout/frames/layout-frame-workspaces'
import type { MarkdownDropReadScope } from '../../../../../../shared/document-preview/doc-preview-file-access'

const pending = new Map<string, MarkdownDropReadScope>()
const awaiting = new Set<string>()
const listeners = new Set<() => void>()

export function setMarkdownDropTabScope(tabId: string, scope: MarkdownDropReadScope): void {
  pending.set(tabId, scope)
  awaiting.add(tabId)
  listeners.forEach((listener) => listener())
}

export function forgetMarkdownDropTabScope(tabId: string): void {
  awaiting.delete(tabId)
  if (pending.delete(tabId)) {
    listeners.forEach((listener) => listener())
  }
}

export function markdownDropTabScope(
  workspaceId: string,
  tabId: string
): MarkdownDropReadScope | undefined {
  const local = pending.get(tabId)
  const view = layoutFrameWorkspace(workspaceId)?.tabs.find((tab) => tab.id === tabId)?.editorView
    ?.view
  const framed = view?.mode === 'markdown-preview' ? view.markdownDropReadScope : undefined
  if (local && framed?.generation === local.generation) {
    awaiting.delete(tabId)
  }
  if (framed && (!local || !awaiting.has(tabId))) {
    pending.set(tabId, framed)
    return framed
  }
  if (local) {
    return local
  }
  return undefined
}

export function useMarkdownDropTabScope(
  workspaceId: string | undefined,
  tabId: string | null | undefined
): MarkdownDropReadScope | undefined {
  const get = () => (workspaceId && tabId ? markdownDropTabScope(workspaceId, tabId) : undefined)
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    get,
    get
  )
}
