import { isValidElement, type ReactElement } from 'react'
import { toast, type ExternalToast, type ToastT } from 'sonner'
import { create } from 'zustand'

type ToastText = { title: string; description?: string }
type ToastEntry = ToastText & { id: number; time: number }

export const useToastHistory = create<ToastEntry[]>(() => [])
const summaries = new WeakMap<ReactElement, ToastText>()
const seen = new WeakSet<ToastT>()
let active = new Map<ToastT['id'], number>()
let nextId = 0

export function clearToastHistory(): void {
  useToastHistory.setState([], true)
}

export function showToastCard(
  summary: ToastText | undefined,
  render: (id: ToastT['id']) => ReactElement,
  options: ExternalToast
): ToastT['id'] {
  return toast.custom((id) => {
    const card = render(id)
    if (summary) {
      summaries.set(card, summary)
    }
    return card
  }, options)
}

function toastText(item: ToastT): ToastText | undefined {
  if (isValidElement(item.jsx)) {
    return summaries.get(item.jsx)
  }
  const title = typeof item.title === 'string' ? item.title : ''
  const description = typeof item.description === 'string' ? item.description : ''
  return title || description ? { title, description } : undefined
}

export function recordToasts(toasts: readonly ToastT[]): void {
  const live: typeof active = new Map()
  const added: ToastEntry[] = []
  for (const item of toasts) {
    if (item.type === 'loading' || item.toasterId) {
      continue
    }
    // Sonner reuses IDs after dismissal. Only replace updates to a still-visible toast.
    const id = active.get(item.id) ?? ++nextId
    live.set(item.id, id)
    if (seen.has(item)) {
      continue
    }
    seen.add(item)
    const text = toastText(item)
    if (text) {
      added.push({ ...text, id, time: Date.now() })
    }
  }
  active = live
  if (added.length) {
    const updated = new Set(added.map((entry) => entry.id))
    useToastHistory.setState(
      (entries) => [...added, ...entries.filter((entry) => !updated.has(entry.id))].slice(0, 50),
      true
    )
  }
}
