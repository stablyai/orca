export type PreparedChatCodexHome = {
  key: string
  generation: number
  home: string
}

export type PendingChatCodexHome = {
  key: string
  generation: number
  promise: Promise<{ matched: boolean; home: string | null }>
}
