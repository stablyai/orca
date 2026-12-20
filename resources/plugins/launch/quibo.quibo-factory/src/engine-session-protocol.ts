declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    'engine-open-session': {
      params: { ticketId: string; organisation: string }
      result: { ok: boolean; error: string | null }
    }
  }
}

export {}
