// Electron-free: forked helper and the usage scan worker share this contract.

import type { CopilotUsageParsedEvent } from './types'

export type CopilotWslSqliteProcessRequest = {
  id: number
  dbPath: string
}

export type CopilotWslSqliteProcessResponse =
  | { id: number; ok: true; events: CopilotUsageParsedEvent[] }
  | { id: number; ok: false; error: string }
