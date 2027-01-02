import type { ToastT } from 'sonner'
import { create } from 'zustand'

type ToastEntry = {
  id: ToastT['id']
  time: number
  title: string
  description: string
}

export const useToastHistory = create<ToastEntry[]>(() => [])
const seen = new WeakSet<ToastT>()

export function clearToastHistory(): void {
  useToastHistory.setState([], true)
}

// Keep only text. Replaying JSX or callbacks could expose stale actions from another workspace.
export function recordToasts(toasts: readonly ToastT[]): void {
  for (const toast of toasts.toReversed()) {
    if (seen.has(toast)) {
      continue
    }
    seen.add(toast)
    if (toast.type === 'loading' || toast.toasterId) {
      continue
    }
    const title = typeof toast.title === 'string' ? toast.title : ''
    const description = typeof toast.description === 'string' ? toast.description : ''
    if (!title && !description) {
      continue
    }
    const entry = { id: toast.id, time: Date.now(), title, description }
    useToastHistory.setState(
      (entries) => [entry, ...entries.filter((item) => item.id !== toast.id)].slice(0, 50),
      true
    )
  }
}
