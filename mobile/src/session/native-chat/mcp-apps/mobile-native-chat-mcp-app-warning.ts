import * as z from 'zod'
import { durableDraftRowKey } from '../../../drafts/durable-draft-rows'
import { decodeDeviceStoreValue } from '../../../device-store/device-store-value-codec'
import type { PageDeviceStore } from '../../../mobile-web-shell/bridge/page-storage/page-device-store'

const warning = z.object({
  tool: z.string().max(512).optional(),
  receipt: z.string().uuid().optional(),
  delivered: z.boolean().optional(),
  notDispatched: z.boolean().optional(),
  cleanup: z.boolean().optional(),
  attemptId: z.string().uuid().optional()
})
export type Warning = z.infer<typeof warning>

export function readWarning(value: string): Warning {
  // Earlier releases stored only a nonce. Keep that warning until explicitly cleared.
  return warning.safeParse(decodeDeviceStoreValue(value)).data ?? {}
}

export function outcomeRows(
  sessionId: string,
  itemId: string,
  viewId?: string,
  legacyRow?: string
) {
  const id = [sessionId, itemId, viewId]
  const original = durableDraftRowKey('mcp-outcome', '', JSON.stringify(id))
  if (viewId || !legacyRow) {
    return { key: original }
  }
  const key = durableDraftRowKey('mcp-outcome', '', JSON.stringify([...id, legacyRow]))
  return { key, priorKey: original }
}

export async function readOutcomeRows(
  store: PageDeviceStore | null,
  key: string,
  priorKey?: string
) {
  const read = await store?.read('draft', priorKey ? [key, priorKey] : [key])
  if (
    read?.status !== 'ok' ||
    read.values[0] === undefined ||
    (priorKey && read.values[1] === undefined)
  ) {
    return null
  }
  const saved = read.values[0]
  return { saved, prior: saved === null ? (read.values[1] ?? null) : null }
}
