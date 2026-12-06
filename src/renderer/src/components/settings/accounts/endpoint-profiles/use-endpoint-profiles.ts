import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { runWithFinally } from '@/lib/run-with-finally'
import { useTranslate } from '@/i18n/use-translate'
import type {
  EndpointProfileAddInput,
  EndpointProfileSelectInput,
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
  const [loadFailed, setLoadFailed] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const mutationPending = useRef(false)
  const actionReserved = useRef(false)
  const pendingRename = useRef<Promise<boolean> | null>(null)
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
        if (current) {
          setState(next)
          setAccess('ready')
        }
      },
      (error: unknown) => {
        if (current) {
          const nextAccess = ownerEnvironmentId ? usageCredentialAccessAfterError(error) : 'ready'
          setState(null)
          setAccess(nextAccess)
          setLoadFailed(nextAccess === 'ready')
        }
      }
    )
    return () => {
      current = false
    }
  }, [ownerTarget, ownerEnvironmentId, loadAttempt])

  const retryLoad = (): void => {
    setLoadFailed(false)
    setLoadAttempt((attempt) => attempt + 1)
  }

  const run = async (id: string, work: () => Promise<void>, isRename = false): Promise<boolean> => {
    // Reserve non-rename actions at click time so a second click during a rename cannot queue behind it
    // and then lose the mutation slot to the first one.
    if (!isRename) {
      if (actionReserved.current) {
        return false
      }
      actionReserved.current = true
      setBusyId(id)
    }
    // A label commits on blur, so the click that caused the blur waits for the rename instead of being dropped.
    if (pendingRename.current) {
      await pendingRename.current
    }
    if (mutationPending.current) {
      if (!isRename) {
        actionReserved.current = false
        setBusyId(null)
      }
      return false
    }
    mutationPending.current = true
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
        actionReserved.current = false
        setBusyId(null)
      }
    )
  }

  const rename = (input: EndpointProfileUpdateInput): Promise<boolean> => {
    const renamed = run(
      input.id,
      async () => {
        setState(await callEndpointProfiles(ownerTarget(), { action: 'update', input }))
      },
      true
    )
    pendingRename.current = renamed
    void renamed.then(() => {
      if (pendingRename.current === renamed) {
        pendingRename.current = null
      }
    })
    return renamed
  }

  return {
    state,
    access,
    loadFailed,
    retryLoad,
    busyId,
    testResults,
    add: (input: EndpointProfileAddInput) =>
      run('add', async () => {
        setState(await callEndpointProfiles(ownerTarget(), { action: 'add', input }))
        toast.success(t('accounts.endpointProfiles.added', 'Endpoint profile saved.'))
      }),
    update: (input: EndpointProfileUpdateInput) =>
      input.label !== undefined
        ? rename(input)
        : run(input.id, async () => {
            setState(await callEndpointProfiles(ownerTarget(), { action: 'update', input }))
          }),
    select: (input: EndpointProfileSelectInput) =>
      run(input.id ?? input.agent, async () => {
        setState(await callEndpointProfiles(ownerTarget(), { action: 'select', input }))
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
