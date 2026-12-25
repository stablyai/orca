import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentHealthProvider, AgentHealthSnapshot } from '#shared/agent-accounts/agent-health'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'

const POLL_MS = 15 * 60_000
const TIMEOUT_MS = 30_000

type Probe = { snapshot?: AgentHealthSnapshot; pending?: boolean; failed?: boolean }

export function useAgentHealth(
  target: RuntimeClientTarget,
  wslDistro: string | null,
  probeClaude: boolean,
  probeCodex: boolean
) {
  const [probes, setProbes] = useState<Partial<Record<AgentHealthProvider, Probe>>>({})
  const inFlight = useRef(new Map<AgentHealthProvider, Promise<void>>())
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const check = useCallback(
    (provider: AgentHealthProvider): Promise<void> => {
      const existing = inFlight.current.get(provider)
      if (existing) {
        return existing
      }
      setProbes((current) => ({ ...current, [provider]: { ...current[provider], pending: true } }))
      const request = async () =>
        environmentId
          ? callRuntimeRpc<AgentHealthSnapshot>(
              { kind: 'environment', environmentId },
              'preflight.probeAgentHealthProvider',
              { provider },
              { timeoutMs: TIMEOUT_MS }
            )
          : window.api.preflight.probeAgentHealthProvider({
              provider,
              ...(wslDistro ? { wslDistro } : {})
            })
      const pending = request()
        .then(
          (snapshot) => setProbes((current) => ({ ...current, [provider]: { snapshot } })),
          (error: unknown) =>
            setProbes((current) => ({
              ...current,
              [provider]: {
                failed: !(error instanceof RuntimeRpcCallError && error.code === 'method_not_found')
              }
            }))
        )
        .finally(() => inFlight.current.delete(provider))
      inFlight.current.set(provider, pending)
      return pending
    },
    [environmentId, wslDistro]
  )

  useEffect(() => {
    if (!probeClaude && !probeCodex) {
      return
    }
    return installWindowVisibilityInterval({
      intervalMs: POLL_MS,
      slowWhileUnfocused: true,
      run: () => {
        if (probeClaude) {
          void check('claude')
        }
        if (probeCodex) {
          void check('codex')
        }
      }
    })
  }, [check, probeClaude, probeCodex])

  return { probes, check }
}
