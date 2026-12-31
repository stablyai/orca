import { useCallback, useMemo } from 'react'
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import * as z from 'zod'
import { hostQueryKey } from '../query/host-query-key'
import type { PersistedHostFamily } from '../query/host-query-persistence'

export const lastDictationMicFamily: PersistedHostFamily<boolean> = {
  family: 'dictation.mic',
  persist: { version: 1, dataSchema: z.boolean() }
}

// The microphone is the paired computer's, whichever server runs the workspace.
export const lastDictationMicKey = (hostId: string) =>
  hostQueryKey(hostId, lastDictationMicFamily.family, { exec: 'local' }, {})

const LAST_MIC_META = { streamBacked: true, persist: lastDictationMicFamily.persist }

/** Whether this computer's microphone was last shown, so a screen opens with its keys where they stay. */
export function useLastDictationMic(hostId: string) {
  const queryClient = useQueryClient()
  const key = useMemo(() => lastDictationMicKey(hostId), [hostId])
  const { data: lastShown } = useQuery<boolean>({
    queryKey: key,
    queryFn: skipToken,
    meta: LAST_MIC_META,
    notifyOnChangeProps: ['data']
  })
  const rememberShown = useCallback(
    (shown: boolean): void => {
      if (hostId && queryClient.getQueryData<boolean>(key) !== shown) {
        queryClient.setQueryData<boolean>(key, shown)
      }
    },
    [hostId, key, queryClient]
  )
  return { lastShown, rememberShown }
}
