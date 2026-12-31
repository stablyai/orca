import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { useEffect, useRef, useState } from 'react'
import { useSkillInstallHostBlock } from './use-skill-install-host-block'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'

/** Report target-host agents, or null when unknown; remote detection must not infer absence from client-local probes. */
export function useSkillInstallDetectedAgents(target: {
  environmentId: string
  wslDistro?: string | null
}): readonly string[] | null {
  const [detected, setDetected] = useState<readonly string[] | null>(null)
  const generationRef = useRef(0)
  const { environmentId, wslDistro } = target
  const isWslHost = useAppStoreKey('runtimeEnvironments', (environments) =>
    environments.some((entry) => entry.id === environmentId && isWslHostRuntimeEnvironment(entry))
  )
  /** What the host last listed, for one that is idle or stopped now. */
  const lastListed = useAppStoreKey('runtimeDetectedAgentIds', (ids) =>
    isWslHost ? (ids[environmentId] ?? null) : null
  )
  const askWslHost = useSkillInstallHostBlock(environmentId) === null && isWslHost

  useEffect(() => {
    const generation = ++generationRef.current
    const isCurrent = (): boolean => generation === generationRef.current
    setDetected(null)
    const probe = async (): Promise<readonly string[] | null> => {
      if (askWslHost) {
        // Background: choosing the host is a click, and a person's call may boot an idle host's distro.
        return callRuntimeRpc<
          Extract<RpcResultByMethod['preflight.detectAgents'], readonly unknown[]>
        >({ kind: 'environment', environmentId }, 'preflight.detectAgents', undefined, {
          background: true,
          wake: false
        })
      }
      if (environmentId !== 'local') {
        return null
      }
      return window.api.preflight.detectAgents(wslDistro ? { wslDistro } : undefined)
    }
    void probe()
      .then((agents) => {
        if (isCurrent()) {
          setDetected(agents)
        }
      })
      .catch((cause) => {
        console.warn('[skills] agent detection failed:', cause)
      })
    return () => {
      generationRef.current += 1
    }
  }, [askWslHost, environmentId, wslDistro])

  return detected ?? lastListed
}
