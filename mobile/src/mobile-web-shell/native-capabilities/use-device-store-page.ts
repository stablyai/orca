import { useLayoutEffect, useState } from 'react'
import { processDeviceStore } from '../../device-store/device-store'
import { BRIDGE_STORE_VERB } from '../bridge/native-capabilities/bridge-store-verb'
import { createDeviceStorePage, serveDeviceStoreVerb } from './device-store-verb-server'

export function useDeviceStorePage(hostId: string, sessionId: string | null) {
  const [page] = useState(createDeviceStorePage)
  useLayoutEffect(() => page.close, [page, sessionId, hostId])
  return {
    verb: BRIDGE_STORE_VERB,
    close: page.close,
    serve: (params: unknown) => serveDeviceStoreVerb(processDeviceStore(), hostId, params, page)
  } as const
}
