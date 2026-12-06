import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { runWithFinally } from '@/lib/run-with-finally'
import { useTranslate } from '@/i18n/use-translate'
import type {
  EndpointProfileAddInput,
  EndpointProfilesState,
  EndpointProfileTestResult,
  EndpointProfileUpdateInput
} from '../../../../../../shared/endpoint-profiles/endpoint-profile-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  callEndpointProfiles,
  UsageCredentialsHostOutdatedError
} from '@/runtime/provider-accounts/usage/runtime-usage-credentials-client'
import {
  usageCredentialAccessAfterError,
  type UsageCredentialAccess
} from '../usage/usage-credential-host'

const LOCAL_OWNER: RuntimeClientTarget = { kind: 'local' }

/** Key by owner so switching hosts resets the list. */
export function useEndpointProfiles(owner: RuntimeClientTarget = LOCAL_OWNER) {
  const t = useTranslate()
  const [state, setState] = useState<EndpointProfilesState | null>(null)
  const [access, setAccess] = useState<UsageCredentialAccess>(
    owner.kind === 'local' ? 'ready' : 'checking'
  )
  const [busyId, setBusyId] = useState<string | null>(null)
  const [testResults, setTestResults] = useState<Record<string, EndpointProfileTestResult>>({})
  const mutationPending = useRef(false)
  const ownerEnvironmentId = owner.kind === 'environment' ? owner.environmentId : null

  const ownerTarget = useCallback(
    (): RuntimeClientTarget =>
      ownerEnvironmentId ? { kind: 'environment', environmentId: ownerEnvironmentId } : LOCAL_OWNER,
    [ownerEnvironmentId]
  )

  useEffect(() => {
    let current = true
    void callEndpointProfiles(ownerTarget(), { action: 'getState' }).then(
      (next) => {
        if (current && !mutationPending.current) {
          setState(next)
          setAccess('ready')
        }
      },
      (error: unknown) => {
        if (current) {
          setState(null)
          setAccess(ownerEnvironmentId ? usageCredentialAccessAfterError(error) : 'ready')
        }
      }
    )
    return () => {
      current = false
    }
  }, [ownerTarget, ownerEnvironmentId])

  const run = async (id: string, work: () => Promise<void>): Promise<boolean> => {
    if (mutationPending.current) {
      return false
    }
    mutationPending.current = true
    setBusyId(id)
    return runWithFinally(
      async () => {
        try {
          await work()
          return true
        } catch (error) {
          if (error instanceof UsageCredentialsHostOutdatedError) {
            setAccess('outdated')
          }
          toast.error(
            t('accounts.endpointProfiles.updateFailed', 'Endpoint profile update failed.'),
            { description: error instanceof Error ? error.message : String(error) }
          )
          return false
        }
      },
      () => {
        mutationPending.current = false
        setBusyId(null)
      }
    )
  }

  return {
    state,
    access,
    busyId,
    testResults,
    add: (input: EndpointProfileAddInput) =>
      run('add', async () => {
        setState(await callEndpointProfiles(ownerTarget(), { action: 'add', input }))
        toast.success(t('accounts.endpointProfiles.added', 'Endpoint profile saved.'))
      }),
    update: (input: EndpointProfileUpdateInput) =>
      run(input.id, async () => {
        setState(await callEndpointProfiles(ownerTarget(), { action: 'update', input }))
      }),
    remove: (id: string) =>
      run(id, async () => {
        setState(await callEndpointProfiles(ownerTarget(), { action: 'remove', input: { id } }))
        setTestResults((previous) =>
          Object.fromEntries(Object.entries(previous).filter(([key]) => key !== id))
        )
      }),
    test: (id: string) =>
      run(id, async () => {
        const result = await callEndpointProfiles(ownerTarget(), { action: 'test', input: { id } })
        setTestResults((previous) => ({ ...previous, [id]: result }))
        if (result.ok) {
          setState(await callEndpointProfiles(ownerTarget(), { action: 'getState' }))
        }
      })
  }
}
