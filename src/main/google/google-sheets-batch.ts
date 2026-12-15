import * as z from 'zod'
import type { GoogleApi } from './google-api-client'
import { SHEETS_API } from './google-sheets-edit-target'

export function changeSheet<T>(
  api: GoogleApi,
  spreadsheetId: string,
  request: unknown,
  read: (body: unknown) => T | null
) {
  return api.send(
    'sheets',
    {
      method: 'POST',
      url: `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      json: { requests: [request] }
    },
    read
  )
}

export function newTabReply(kind: 'addSheet' | 'duplicateSheet') {
  const tab = z.object({
    properties: z.object({ sheetId: z.number().int().nonnegative(), title: z.string() })
  })
  const response = z.object({ replies: z.tuple([z.object({ [kind]: tab })]) })
  return (body: unknown) => response.safeParse(body).data?.replies[0]?.[kind]?.properties ?? null
}

export function changedSheetReply(body: unknown) {
  return z.object({ spreadsheetId: z.string() }).safeParse(body).data ?? null
}
