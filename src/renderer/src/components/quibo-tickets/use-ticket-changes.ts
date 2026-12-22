import { useCallback, useEffect, useMemo, useState } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type {
  QuiboPostDiagramsResult,
  QuiboTicketChanges,
  QuiboTicketDiagramsState
} from '../../../../shared/quibo/ticket-changes'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getTicketChangesRpc,
  getTicketDiagramsRpc,
  makeTicketDiagramsRpc,
  postTicketDiagramsRpc
} from './ticket-changes-client'

const CHANGES_POLL_MS = 60_000
const RUNNING_POLL_MS = 2_000

export type TicketChangesQuestion = {
  /** Null is this computer. */
  environmentId: string | null
  orgName: string
  ticketId: string
  title: string
  workspaceId: string | null
  prUrl: string | null
}

export type TicketChangesState = {
  /** Null while the first answer is on its way. */
  changes: QuiboTicketChanges | null
  diagrams: QuiboTicketDiagramsState | null
  running: boolean
  posting: boolean
  posted: QuiboPostDiagramsResult | null
  make: () => void
  post: () => void
}

const failure = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** The diff is read while shown; the agent and the comment only start from `make` and `post`. */
export function useTicketChanges(question: TicketChangesQuestion): TicketChangesState {
  const { environmentId, orgName, ticketId, title, workspaceId, prUrl } = question
  const target = useMemo<RuntimeClientTarget>(
    () => (environmentId ? { kind: 'environment', environmentId } : { kind: 'local' }),
    [environmentId]
  )
  const [changes, setChanges] = useState<QuiboTicketChanges | null>(null)
  const [diagrams, setDiagrams] = useState<QuiboTicketDiagramsState | null>(null)
  const [starting, setStarting] = useState(false)
  const [posting, setPosting] = useState(false)
  const [posted, setPosted] = useState<QuiboPostDiagramsResult | null>(null)

  useEffect(() => {
    let current = true
    const read = (): void => {
      void getTicketChangesRpc(target, { workspaceId, prUrl }).then((next) => {
        if (current) {
          setChanges(next)
        }
      })
    }
    read()
    const stop = installWindowVisibilityInterval({
      run: read,
      intervalMs: CHANGES_POLL_MS,
      slowWhileUnfocused: true
    })
    return () => {
      current = false
      stop()
    }
  }, [target, workspaceId, prUrl])

  const running = diagrams?.run.state === 'running'
  useEffect(() => {
    let current = true
    const read = (): void => {
      // A failed read keeps what is shown; the next one answers.
      void getTicketDiagramsRpc(target, { orgName, ticketId }).then(
        (next) => {
          if (current) {
            setDiagrams(next)
          }
        },
        () => {}
      )
    }
    read()
    const stop = installWindowVisibilityInterval({
      run: read,
      intervalMs: running ? RUNNING_POLL_MS : CHANGES_POLL_MS,
      slowWhileUnfocused: true
    })
    return () => {
      current = false
      stop()
    }
  }, [target, orgName, ticketId, running])

  const make = useCallback(() => {
    setPosted(null)
    setStarting(true)
    void makeTicketDiagramsRpc(target, { orgName, ticketId, title, workspaceId, prUrl })
      .then(setDiagrams, (error: unknown) =>
        setDiagrams((known) => ({
          run: { state: 'failed', error: failure(error) },
          diagrams: known?.diagrams ?? null
        }))
      )
      .then(() => setStarting(false))
  }, [target, orgName, ticketId, title, workspaceId, prUrl])

  const post = useCallback(() => {
    if (!prUrl) {
      return
    }
    setPosting(true)
    setPosted(null)
    void postTicketDiagramsRpc(target, { orgName, ticketId, prUrl })
      .catch((error: unknown) => ({ ok: false as const, error: failure(error) }))
      .then((result) => {
        setPosted(result)
        setPosting(false)
      })
  }, [target, orgName, ticketId, prUrl])

  return { changes, diagrams, running: starting || running, posting, posted, make, post }
}
