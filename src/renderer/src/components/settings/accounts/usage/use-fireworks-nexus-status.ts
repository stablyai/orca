import { useCallback, useEffect, useRef, useState } from 'react'
import type { FireworksNexusStatus } from '../../../../../../shared/agent-accounts/usage-credentials/fireworks-nexus-status'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { runWithFinally } from '@/lib/run-with-finally'
import { callFireworksNexusStatus } from '@/runtime/provider-accounts/usage/runtime-usage-credentials-client'
import {
  usageCredentialAccessAfterError,
  type UsageCredentialAccess
} from './usage-credential-host'
import { appStoreActions } from '@/store/actions'

const LOCAL_OWNER: RuntimeClientTarget = { kind: 'local' }

/** Read-only Nexus sign-in, harness routing and plan standing, keyed by owner. */
export function useFireworksNexusStatus(
  updatedAt: number | undefined,
  owner: RuntimeClientTarget = LOCAL_OWNER
) {
  const [status, setStatus] = useState<FireworksNexusStatus | null>(null)
  const [access, setAccess] = useState<UsageCredentialAccess>(
    owner.kind === 'local' ? 'ready' : 'checking'
  )
  const [reading, setReading] = useState(false)
  const readGeneration = useRef(0)
  const ownerEnvironmentId = owner.kind === 'environment' ? owner.environmentId : null

  const read = useCallback(async (): Promise<void> => {
    const request = ++readGeneration.current
    const target: RuntimeClientTarget = ownerEnvironmentId
      ? { kind: 'environment', environmentId: ownerEnvironmentId }
      : LOCAL_OWNER
    try {
      const next = await callFireworksNexusStatus(target)
      if (request === readGeneration.current) {
        setStatus(next)
        setAccess('ready')
      }
    } catch (error: unknown) {
      if (request === readGeneration.current) {
        setStatus(null)
        // Local status stays readable even when its probe fails.
        setAccess(ownerEnvironmentId ? usageCredentialAccessAfterError(error) : 'ready')
      }
    }
  }, [ownerEnvironmentId])

  useEffect(() => {
    void read()
    return () => {
      readGeneration.current += 1
    }
  }, [read, updatedAt])

  const refresh = async (): Promise<void> => {
    setReading(true)
    await runWithFinally(
      async () => {
        await appStoreActions.refreshFireworksNexusRateLimits()
        await read()
      },
      () => setReading(false)
    )
  }

  return { status, access, reading, refresh }
}
