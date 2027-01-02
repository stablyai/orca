import { useCallback, useEffect, useRef, useState } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import {
  bitbucketCredentialStatus,
  BitbucketCredentialsHostOutdatedError
} from '@/runtime/source-control/bitbucket/runtime-bitbucket-credentials-client'
import type { BitbucketConnectionStatus } from '#shared/bitbucket/bitbucket-credentials'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

/** What one host says about its saved credential: metadata only, never the secret. */
export function useStoredBitbucketConnection(target: RuntimeClientTarget | null): {
  connection: BitbucketConnectionStatus | null
  connectionLoadError: string | null
  loadConnection: () => Promise<void>
} {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const [connection, setConnection] = useState<BitbucketConnectionStatus | null>(null)
  const [connectionLoadError, setConnectionLoadError] = useState<string | null>(null)
  const connectionLoadGenerationRef = useRef(0)

  // Read metadata only; mounting must not decrypt secrets or trigger keychain prompts.
  const loadConnection = useCallback(async () => {
    const generation = ++connectionLoadGenerationRef.current
    if (!target) {
      return
    }
    try {
      const next = await bitbucketCredentialStatus(target)
      if (mountedRef.current && generation === connectionLoadGenerationRef.current) {
        setConnection(next)
        setConnectionLoadError(null)
      }
    } catch (error) {
      // Report unreadable state as unknown rather than indistinguishable from missing credentials.
      if (mountedRef.current && generation === connectionLoadGenerationRef.current) {
        setConnectionLoadError(
          error instanceof BitbucketCredentialsHostOutdatedError
            ? error.message
            : t(
                'auto.components.settings.bitbucket.integration.card.statusLoadFailed',
                'Could not check for a saved Bitbucket credential.'
              )
        )
      }
    }
  }, [mountedRef, target, t])

  useEffect(() => {
    void loadConnection()
  }, [loadConnection])

  return { connection, connectionLoadError, loadConnection }
}
