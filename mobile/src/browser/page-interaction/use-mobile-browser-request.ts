import { useCallback, type Dispatch, type SetStateAction } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import {
  browserErrorMessage,
  shouldSurfaceBrowserError
} from '../screencast/mobile-browser-frame-state'

export type BrowserPageParams = { worktree: string; page: string }
/** Says so, unless quiet, and returns true while the computer is out of reach. */
export type RefusesBrowserInput = (options?: { quiet?: boolean }) => boolean
// Centralize current-page guard, busy state and 15s default; caller supplies client/page/send options.
export type BrowserPageCommandSend<Value = unknown> = (
  client: RpcClient,
  base: BrowserPageParams,
  options: SendRequestOptions
) => Promise<Value>

type BrowserRequestArgs = {
  busyRef: { current: boolean }
  client: RpcClient | null
  connected: boolean
  onToast: (message: string) => void
  pageId: string | null
  setBusy: Dispatch<SetStateAction<boolean>>
  setError: Dispatch<SetStateAction<string | null>>
  worktreeId: string
}
export function useMobileBrowserRequest(args: BrowserRequestArgs) {
  const { busyRef, client, connected, onToast, pageId, setBusy, setError, worktreeId } = args
  const pageParams = useCallback((): BrowserPageParams | null => {
    if (!pageId) {
      return null
    }
    return {
      worktree: `id:${worktreeId}`,
      page: pageId
    }
  }, [pageId, worktreeId])

  // Nothing is kept for later: after a reconnect it could land on another page or field.
  const refusesInput = useCallback<RefusesBrowserInput>(
    (options) => {
      if (!connected && !options?.quiet) {
        onToast(translate('session.terminalInput.notSentReconnecting', 'Not sent, reconnecting'))
      }
      return !connected
    },
    [connected, onToast]
  )

  // Generic reply type preserves reader’s checked value; refused/failed commands stay caller-checked null.
  const sendBrowserRequest = useCallback(
    async function sendBrowserCommand<Value>(
      send: BrowserPageCommandSend<Value>,
      opts: { showBusy?: boolean; suppressError?: boolean; timeoutMs?: number } = {}
    ): Promise<Value | null> {
      const base = pageParams()
      if (!client || !base || refusesInput()) {
        return null
      }
      if (opts.showBusy) {
        busyRef.current = true
        setBusy(true)
      }
      try {
        const result = await send(client, base, { timeoutMs: opts.timeoutMs ?? 15_000 })
        setError(null)
        return result
      } catch (err) {
        const message = browserErrorMessage(
          err,
          translate(
            'session.useContentCreateActions.browserCommandFailed',
            'Browser command failed'
          )
        )
        if (!opts.suppressError && shouldSurfaceBrowserError(message)) {
          setError(message)
        }
        return null
      } finally {
        if (opts.showBusy) {
          busyRef.current = false
          setBusy(false)
        }
      }
    },
    [client, pageParams, refusesInput]
  )
  return { pageParams, refusesInput, sendBrowserRequest }
}
