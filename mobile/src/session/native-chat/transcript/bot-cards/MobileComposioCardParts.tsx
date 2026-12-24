// The pieces the phone's Composio setup cards share: what they act on, and the host call with its busy
// state.
import { useState } from 'react'
import type { ComposioSetupCardRef } from '../../../../../../src/shared/composio/composio-setup-card'
import { errorMessage } from '../../../../../../src/shared/errors/error-message'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { MobileComposio } from './mobile-composio-store'

/** What a Composio card acts on: the chat's host, the bot, and its Composio as last read. */
export type MobileComposioScope = {
  client: RpcClient
  hostKey: string
  card: ComposioSetupCardRef
  botName: string
  view: MobileComposio
  fontScale: number
}

/** Runs one host call with the card's busy state and the host's refusal to show. */
export function useComposioCall(): {
  busy: boolean
  error: string | null
  setError: (error: string | null) => void
  run: (work: () => Promise<void>) => Promise<boolean>
} {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (work: () => Promise<void>): Promise<boolean> => {
    setBusy(true)
    setError(null)
    try {
      await work()
      return true
    } catch (caught) {
      setError(errorMessage(caught))
      return false
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, setError, run }
}
