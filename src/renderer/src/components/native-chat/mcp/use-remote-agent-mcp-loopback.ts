import { useCallback, useEffect, useRef, useState } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  openAgentMcpRemoteLoopback,
  type AgentMcpRemoteLoopbackHandle
} from '@/runtime/mcp-servers/remote-oauth-loopback'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AgentSessionMcpOperation,
  AgentSessionMcpResult,
  AgentSessionMcpSignIn
} from '../../../../../shared/agent-session/options/protocol/agent-session-mcp'
import { createAgentSessionMcpPanelHook } from '../../../../../shared/agent-session/view/use-agent-session-mcp-panel'

const useAgentSessionMcpPanel = createAgentSessionMcpPanelHook({
  useCallback,
  useEffect,
  useRef,
  useState
})

// Matches the agents' five-minute OAuth callback window.
const SIGN_IN_WINDOW_MS = 5 * 60_000

/**
 * `/mcp` panel hook with Desktop local loopback callback relay for remote agent sign-ins
 * (Claude/Codex). Falls back to `runtime: 'remote'` (manual paste) on paired web clients or if
 * local binding fails.
 */
export function useDesktopAgentSessionMcpPanel({
  host,
  call,
  refreshKey,
  reconnectFeedback,
  openBrowser
}: {
  host: RuntimeClientTarget
  call: (operation: AgentSessionMcpOperation) => Promise<AgentSessionMcpResult>
  refreshKey: string
  reconnectFeedback: boolean
  openBrowser: (url: string) => void
}) {
  const mountedRef = useMountedRef()
  const remoteHost = host.kind !== 'local' || isPairedWebClientWindow()
  const canCatchLocally =
    host.kind === 'environment' &&
    !isPairedWebClientWindow() &&
    window.api?.oauthLoopback !== undefined

  const activeRef = useRef<{ url: string; handle: AgentMcpRemoteLoopbackHandle } | null>(null)
  const expectedUrlRef = useRef<string | null>(null)
  const prevUrlRef = useRef<string | null>(null)
  const refreshRef = useRef<() => Promise<void>>(() => Promise.resolve())
  const runRef = useRef<
    (
      op: Exclude<AgentSessionMcpOperation, { action: 'status' }>
    ) => Promise<AgentSessionMcpResult | null>
  >(() => Promise.resolve(null))
  const [relayState, setRelayState] = useState<{
    url: string
    status: 'binding' | 'active' | 'fallback'
  } | null>(null)

  const clearActive = useCallback((): void => {
    expectedUrlRef.current = null
    activeRef.current?.handle.cancel()
    activeRef.current = null
    setRelayState(null)
  }, [])

  useEffect(() => clearActive, [clearActive])

  const openSignInUrl = useCallback(
    (url: string, signIn?: AgentSessionMcpSignIn): void => {
      if (!canCatchLocally || signIn?.finish !== 'callback') {
        openBrowser(url)
        return
      }
      if (activeRef.current?.url === url) {
        openBrowser(url)
        return
      }
      activeRef.current?.handle.cancel()
      activeRef.current = null
      expectedUrlRef.current = url
      setRelayState({ url, status: 'binding' })
      void openAgentMcpRemoteLoopback(
        url,
        SIGN_IN_WINDOW_MS,
        async (callbackUrl) => {
          if (activeRef.current?.url === url) {
            activeRef.current = null
          }
          const operation = {
            action: 'finishSignIn',
            server: signIn.server,
            callbackUrl
          } as const
          const ran = await runRef.current(operation)
          const reply =
            ran ??
            (await call(operation)
              .catch((): AgentSessionMcpResult => ({ status: 'failed', message: null }))
              .finally(() => {
                void refreshRef.current()
              }))
          if (reply.status === 'ok') {
            return { ok: true }
          }
          if (mountedRef.current) {
            setRelayState((state) => (state?.url === url ? { url, status: 'fallback' } : state))
          }
          return {
            ok: false,
            ...(reply.status === 'failed' && reply.message ? { line: reply.message } : {})
          }
        },
        () => {
          if (activeRef.current?.url === url) {
            activeRef.current = null
          }
          if (mountedRef.current) {
            setRelayState((state) => (state?.url === url ? { url, status: 'fallback' } : state))
          }
        }
      ).then((handle) => {
        if (!mountedRef.current || expectedUrlRef.current !== url) {
          handle?.cancel()
          return
        }
        if (handle) {
          activeRef.current = { url, handle }
          setRelayState({ url, status: 'active' })
        } else {
          setRelayState({ url, status: 'fallback' })
        }
        openBrowser(url)
      })
    },
    [call, canCatchLocally, mountedRef, openBrowser]
  )

  const panel = useAgentSessionMcpPanel(call, openSignInUrl, refreshKey, { reconnectFeedback })
  const signInUrl = panel.signIn?.url ?? null
  const panelRetry = panel.retry
  const panelRun = panel.run
  const panelDismiss = panel.dismissSignIn

  useEffect(() => {
    refreshRef.current = panelRetry
    runRef.current = panelRun
    if (prevUrlRef.current !== null && prevUrlRef.current !== signInUrl) {
      const endedUrl = prevUrlRef.current
      if (expectedUrlRef.current === endedUrl) {
        expectedUrlRef.current = null
      }
      if (activeRef.current?.url === endedUrl) {
        activeRef.current.handle.cancel()
        activeRef.current = null
      }
      setRelayState((state) => (state?.url === endedUrl ? null : state))
    }
    prevUrlRef.current = signInUrl
  }, [signInUrl, panelRetry, panelRun])

  const dismissSignIn = useCallback(() => {
    clearActive()
    panelDismiss()
  }, [clearActive, panelDismiss])

  const activeRelay =
    signInUrl !== null && relayState?.url === signInUrl && relayState.status !== 'fallback'
  const runtime: 'local' | 'remote' = remoteHost && !activeRelay ? 'remote' : 'local'

  return { ...panel, dismissSignIn, runtime }
}
