import { useEffect, useEffectEvent, useRef } from 'react'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { MobileGitStatusHostPayload as MobileGitStatusResult } from '../../../git/git-status-reply-schema'
import {
  loadMobilePrCreateDraft,
  type MobilePrCreateDraft
} from '../../creation/mobile-pr-create-draft'
import { errorMessage } from '../../../../../../src/shared/errors/error-message'

/**
 * Seeds Create PR once per open, and not over a kept draft: a reconnect or a status reload must not
 * overwrite what was typed. Opening the sheet is the act, so only its first seed read may start a
 * stopped WSL distro; a reconnect's re-run before the seed lands stays passive (E9).
 */
export function useMobilePrCreateSeed(args: {
  client: RpcClient | null
  gitBranch: string | null
  worktreeId: string
  statusRef: { readonly current: MobileGitStatusResult | null }
  commitsAheadRef: { readonly current: number | null | undefined }
  kept: boolean
  onSeeded: (draft: MobilePrCreateDraft) => void
  onError: (message: string) => void
}): void {
  const { client, gitBranch, worktreeId, statusRef, commitsAheadRef } = args
  const seedRef = useRef(args.kept)
  const wakeRef = useRef(true)
  const seeded = useEffectEvent(args.onSeeded)
  const failed = useEffectEvent(args.onError)

  useEffect(() => {
    if (!client || !gitBranch || seedRef.current) {
      return
    }
    let cancelled = false
    const wake = wakeRef.current
    wakeRef.current = false
    void loadMobilePrCreateDraft(
      client,
      worktreeId,
      { branch: gitBranch, status: statusRef.current, commitsAhead: commitsAheadRef.current },
      wake
    )
      .then((loaded) => {
        if (!cancelled) {
          seedRef.current = true
          seeded(loaded)
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          failed(errorMessage(err))
        }
      })
    return () => {
      cancelled = true
    }
  }, [client, commitsAheadRef, gitBranch, statusRef, worktreeId])
}
