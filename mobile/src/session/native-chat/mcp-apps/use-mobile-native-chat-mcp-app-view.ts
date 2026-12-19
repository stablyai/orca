import { useCallback, useEffect, useState } from 'react'
import {
  canRunMcpApp,
  createMcpAppRefresh,
  watchMcpAppPreview
} from '../../../../../src/shared/native-chat/mcp-apps/mcp-app-refresh'
import type { McpAppSnapshot } from '../../../../../src/shared/native-chat/mcp-apps/native-chat-mcp-app'
import {
  checkMobileMcpAppPreview,
  readMobileNativeChatMcpAppView
} from './mobile-native-chat-mcp-app-view-read'
import type { MobileNativeChatMcpAppViewSource } from './mobile-native-chat-mcp-app-view-source'

export type MobileNativeChatMcpAppViewState =
  | { kind: 'loading' }
  | { kind: 'ready'; view: McpAppSnapshot }
  | { kind: 'failed'; error: string }

function failedView(error = 'unavailable'): MobileNativeChatMcpAppViewState {
  return { kind: 'failed', error }
}

/** Automatic re-asks after a read that got no answer; the reader's tap starts a fresh round. */
const AUTO_RETRY_DELAYS_MS = [1_500, 5_000] as const

/**
 * The view of one tool call, read when its card is drawn and again when the call ends, which is
 * when its result reaches the host's record. Only then can server HTML run.
 */
export function useMobileNativeChatMcpAppView(
  source: MobileNativeChatMcpAppViewSource,
  callId: string,
  revision: string | undefined,
  viewId: string | undefined
): { state: MobileNativeChatMcpAppViewState; retry: () => void } {
  const [state, setState] = useState<MobileNativeChatMcpAppViewState>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const reader = createMcpAppRefresh()
    let stop: (() => void) | undefined
    const load = async (retries: number): Promise<void> => {
      const read = await readMobileNativeChatMcpAppView(source, callId, revision, viewId)
      if (!reader.active) {
        return
      }
      if (read.kind === 'ready') {
        const view = viewId ? read.view : { ...read.view, toolsDisabled: true }
        setState({ kind: 'ready', view })
        if (read.view.preview) {
          stop = watchMcpAppPreview(
            () => checkMobileMcpAppPreview(source, callId, revision, viewId),
            (terminal) =>
              setState({
                kind: 'ready',
                view: { ...view, ...terminal, preview: false }
              })
          )
        }
        return
      }
      const delay = read.kind === 'unreachable' ? AUTO_RETRY_DELAYS_MS[retries] : undefined
      if (delay !== undefined) {
        reader.schedule(() => void load(retries + 1), delay)
        return
      }
      setState(failedView(read.kind === 'refused' ? read.error : undefined))
    }
    void load(0)
    return () => {
      reader.dispose()
      stop?.()
    }
  }, [source, callId, revision, viewId, attempt])

  const retry = useCallback(() => {
    setState({ kind: 'loading' })
    setAttempt((current) => current + 1)
  }, [])

  if (state.kind === 'ready' && !canRunMcpApp(state.view)) {
    return {
      state: state.view.preview ? { kind: 'loading' } : failedView(),
      retry
    }
  }
  return { state, retry }
}
