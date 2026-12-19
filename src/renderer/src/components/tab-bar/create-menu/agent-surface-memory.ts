type SurfaceWriter = (key: string, surface: string) => void

/** Persists launch surfaces in launch order: a slow earlier launch never replaces a newer accepted one. */
export function createAgentSurfaceRecorder(write: SurfaceWriter) {
  const tickets = new Map<string, { issued: number; written: number }>()
  return (
    key: string,
    surface: string,
    accepted: boolean | Promise<boolean>
  ): boolean | Promise<boolean> => {
    const ticket = tickets.get(key) ?? { issued: 0, written: 0 }
    tickets.set(key, ticket)
    const order = ++ticket.issued
    const remember = (launched: boolean): boolean => {
      // A refused launch leaves `written` alone, so it cannot block an earlier pending write.
      if (launched && order > ticket.written) {
        ticket.written = order
        write(key, surface)
      }
      return launched
    }
    return accepted instanceof Promise ? accepted.then(remember) : remember(accepted)
  }
}

export const recordAgentSurfaceLaunch = createAgentSurfaceRecorder((key, surface) => {
  try {
    window.localStorage.setItem(key, surface)
  } catch {}
})
