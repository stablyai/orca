import { create } from 'zustand'

type Request = { title: string; resolve: (until: number | null) => void }

export const useCustomSnoozeRequest = create<{ request: Request | null }>(() => ({ request: null }))

/** Asks when the thread should come back; null when the user cancels. */
export function requestCustomSnooze(title: string): Promise<number | null> {
  useCustomSnoozeRequest.getState().request?.resolve(null)
  return new Promise((resolve) => useCustomSnoozeRequest.setState({ request: { title, resolve } }))
}

export function finishCustomSnooze(until: number | null): void {
  const { request } = useCustomSnoozeRequest.getState()
  if (request) {
    useCustomSnoozeRequest.setState({ request: null })
    request.resolve(until)
  }
}
