import { useCallback, useRef, type MutableRefObject } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RuntimeGitLocalBranches } from '../../../../src/shared/worktree/catalog/runtime-worktree-contracts'

type Params = {
  client: RpcClient | null
  mountedRef: MutableRefObject<boolean>
  sendGitRequest: <T>(method: string, params?: Record<string, unknown>) => Promise<T>
  setLocalBranches: (next: RuntimeGitLocalBranches | null) => void
  setLocalBranchesError: (next: string | null) => void
}

// Only the latest request may write, so a slow earlier reply cannot overwrite a retry.
export function useMobileLocalBranchesLoader({
  client,
  mountedRef,
  sendGitRequest,
  setLocalBranches,
  setLocalBranchesError
}: Params) {
  const requestRef = useRef(0)
  return useCallback(() => {
    const request = ++requestRef.current
    const failure = translate('sourceControl.modals.loadBranchesFailed', 'Unable to load branches')
    setLocalBranches(null)
    setLocalBranchesError(null)
    if (!client) {
      setLocalBranchesError(failure)
      return
    }
    // Opening or retrying the picker is a user act, so it may start a stopped WSL distro.
    void sendGitRequest<RuntimeGitLocalBranches>('git.localBranches', { wakeWslDistro: true })
      .then((result) => {
        if (mountedRef.current && requestRef.current === request) {
          setLocalBranches(result)
        }
      })
      .catch((err) => {
        if (mountedRef.current && requestRef.current === request) {
          setLocalBranchesError(err instanceof Error && err.message ? err.message : failure)
        }
      })
  }, [client, mountedRef, sendGitRequest, setLocalBranches, setLocalBranchesError])
}
