import { useEffect, useRef, useState } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { checkHostCloneTarget, type CloneTargetCheck } from './project-admission-operations'
import { errorMessage } from '../../../src/shared/errors/error-message'

const CLONE_CHECK_DEBOUNCE_MS = 400

export type CloneCheckState =
  | { status: 'checking' }
  | { status: 'checked'; check: CloneTargetCheck }
  | { status: 'error'; error: string }
  | null

/**
 * The host's answer for where a clone would land, asked as the URL, name or folder settle. One check is out
 * at a time: the host can't stop one, so edits made while it runs wait for it, then the newest is asked.
 */
export function useCloneTargetCheck(args: {
  /** Null while nothing should be asked: the Clone sheet is closed, a clone runs, or a field is empty. */
  target: { client: RpcClient; url: string; destination: string; folderName: string } | null
}): CloneCheckState {
  const { target } = args
  const [state, setState] = useState<CloneCheckState>(null)
  const inFlight = useRef(false)
  const askAgain = useRef(false)
  const [round, setRound] = useState(0)
  const client = target?.client ?? null
  const url = target?.url ?? ''
  const destination = target?.destination ?? ''
  const folderName = target?.folderName ?? ''
  useEffect(() => {
    if (!client || !url || !destination) {
      return
    }
    let live = true
    setState({ status: 'checking' })
    const wait = setTimeout(() => {
      if (inFlight.current) {
        askAgain.current = true
        return
      }
      inFlight.current = true
      checkHostCloneTarget(client, { url, destination, ...(folderName ? { folderName } : {}) })
        .then(
          (check) => live && setState({ status: 'checked', check }),
          (error: unknown) =>
            live &&
            setState({
              status: 'error',
              error: errorMessage(error)
            })
        )
        .finally(() => {
          inFlight.current = false
          if (askAgain.current) {
            askAgain.current = false
            setRound((value) => value + 1)
          }
        })
    }, CLONE_CHECK_DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(wait)
    }
  }, [client, destination, folderName, round, url])
  return target ? state : null
}
