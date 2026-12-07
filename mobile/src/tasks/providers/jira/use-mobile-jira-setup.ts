import { useLayoutEffect, useRef, useState } from 'react'
import type { JiraSetupOpen } from '../../../../../src/shared/work-items/jira-mobile-setup'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { useRpcClientContext } from '../../../transport/connection/client-context'
import {
  JiraSetupRoute,
  JiraSetupUnavailable,
  type JiraSetupDraft,
  type JiraSetupOutcome
} from './jira-setup-transport'
import {
  checkJiraSetupStatus,
  type JiraSetupAttempt as Attempt,
  type JiraSetupStatusCheck,
  type JiraSetupWork as Work
} from './jira-setup-status-check'

export type { JiraSetupStatusCheck }

const emptyDraft: JiraSetupDraft = { siteUrl: '', email: '', apiToken: '' }

type View =
  | { kind: 'closed' | 'opening' }
  | { kind: 'form'; destination: JiraSetupOpen; stage: 'editing' | 'preparing' | 'sending' }
  | {
      kind: 'refused'
      outcome: Extract<JiraSetupOutcome, { reason: string }>
      destination?: JiraSetupOpen
    }
  | { kind: 'attempt'; attempt: Attempt }

// Site and email survive a lost connection so a reopened form needs only the token again.
type KeptIdentity = { hostId: string; siteUrl: string; email: string }

/** `hostName` is the phone's own name for the paired host, used when the host sends no name. */
export function useMobileJiraSetup(
  hostId: string | undefined,
  client: RpcClient | null,
  active: boolean,
  hostName = ''
) {
  const clients = useRpcClientContext()
  const kept = useRef<KeptIdentity | null>(null)
  const selection = useRef<{
    hostId: string | undefined
    client: RpcClient | null
    active: boolean
  } | null>(null)
  const work = useRef<Work | null>(null)
  const [view, setView] = useState<View>({ kind: 'closed' })
  const draftRef = useRef(emptyDraft)
  const [draft, setDraft] = useState(emptyDraft)
  const [attempts, setAttempts] = useState(() => new Map<string, Attempt>())
  const [status, setStatus] = useState<JiraSetupStatusCheck>('idle')
  const [warnBeforeStartingOver, setWarnBeforeStartingOver] = useState(false)
  const unresolved = hostId ? attempts.get(hostId) : undefined

  function discardDraft() {
    draftRef.current = emptyDraft
    setDraft(emptyDraft)
  }

  function close() {
    work.current?.route.close()
    work.current = null
    discardDraft()
    setStatus('idle')
    setWarnBeforeStartingOver(false)
    setView({ kind: 'closed' })
  }

  useLayoutEffect(() => {
    selection.current = { hostId, client, active }
    if (kept.current?.hostId !== hostId) {
      kept.current = null
    }
    setView({ kind: 'closed' })
    setDraft(emptyDraft)
    setStatus('idle')
    setWarnBeforeStartingOver(false)
    return () => {
      selection.current = null
      work.current?.route.close()
      work.current = null
      draftRef.current = emptyDraft
    }
  }, [hostId, client, active])

  function ownsSelection() {
    return (
      active &&
      Boolean(hostId && client) &&
      selection.current?.active === true &&
      selection.current.hostId === hostId &&
      selection.current.client === client &&
      clients.getAllClients().find((entry) => entry.hostId === hostId)?.client === client
    )
  }

  function keepIdentity() {
    const { siteUrl, email } = draftRef.current
    kept.current = hostId && (siteUrl || email) ? { hostId, siteUrl, email } : null
  }

  function named(destination: JiraSetupOpen): JiraSetupOpen {
    return { ...destination, label: destination.label.trim() || hostName.trim() }
  }

  function remember(attempt: Attempt | null | undefined) {
    if (!hostId) {
      return
    }
    setAttempts((previous) => {
      const next = new Map(previous)
      if (attempt) {
        next.set(hostId, attempt)
      } else {
        next.delete(hostId)
      }
      return next
    })
  }

  async function begin(startNew = false) {
    close()
    if (unresolved && !startNew) {
      setView({ kind: 'attempt', attempt: unresolved })
      return
    }
    setView({ kind: 'opening' })
    let opening: Work | undefined
    try {
      if (!client) {
        throw new JiraSetupUnavailable('jira_setup_destination_changed')
      }
      const lost = () => client.getState() !== 'connected'
      opening = {
        route: new JiraSetupRoute(client, ownsSelection, () => {
          if (work.current === opening) {
            const disconnected = lost()
            if (disconnected && !opening?.handedOff) {
              keepIdentity()
            }
            discardDraft()
            if (!opening?.handedOff) {
              work.current = null
              setView({
                kind: 'refused',
                outcome: {
                  kind: 'nothing-sent',
                  reason: disconnected
                    ? 'jira_setup_connection_lost'
                    : 'jira_setup_destination_changed'
                },
                ...(opening?.destination ? { destination: opening.destination } : {})
              })
            }
          }
        }),
        busy: false,
        handedOff: false
      }
      work.current = opening
      const destination = named(await opening.route.open())
      if (work.current === opening && opening.route.current()) {
        opening.destination = destination
        const keep = kept.current?.hostId === hostId ? kept.current : null
        kept.current = null
        if (keep) {
          draftRef.current = { siteUrl: keep.siteUrl, email: keep.email, apiToken: '' }
          setDraft(draftRef.current)
        }
        setView({ kind: 'form', destination, stage: 'editing' })
      }
    } catch (error) {
      if (!opening || work.current === opening) {
        opening?.route.close()
        work.current = null
        setView({
          kind: 'refused',
          outcome: {
            kind: 'nothing-sent',
            reason:
              client?.getState() !== 'connected'
                ? 'jira_setup_connection_lost'
                : error instanceof JiraSetupUnavailable
                  ? error.reason
                  : 'jira_setup_unavailable'
          }
        })
      }
    }
  }

  function edit(field: keyof JiraSetupDraft, value: string) {
    const pending = work.current
    if (view.kind !== 'form' || !pending || pending.busy) {
      return
    }
    draftRef.current = { ...draftRef.current, [field]: value }
    setDraft(draftRef.current)
  }

  async function submit() {
    const pending = work.current
    if (view.kind !== 'form' || !pending || pending.busy) {
      return
    }
    const { destination } = view
    // A new handoff replaces an earlier unresolved attempt; proof that nothing was sent restores it.
    const previous = unresolved
    pending.busy = true
    setView({ kind: 'form', destination, stage: 'preparing' })
    const { executionHost, source, label } = destination
    const attempt = {
      installationId: pending.route.installationId,
      destination: { executionHost, source, label }
    }
    const outcome = await pending.route.connect(
      destination,
      () => {
        const { siteUrl, email, apiToken } = draftRef.current
        return siteUrl.trim() && email.trim() && apiToken.trim()
          ? { siteUrl: siteUrl.trim(), email: email.trim(), apiToken: apiToken.trim() }
          : null
      },
      () => {
        pending.handedOff = true
        discardDraft()
        remember({ ...attempt, outcome: 'unknown' })
        setView({ kind: 'form', destination, stage: 'sending' })
      }
    )
    if (work.current !== pending) {
      return
    }
    pending.route.close()
    work.current = null
    if ('reason' in outcome && outcome.reason === 'jira_setup_connection_lost') {
      keepIdentity()
    }
    discardDraft()
    if ('reason' in outcome) {
      if (pending.handedOff) {
        remember(previous)
      }
      setView({ kind: 'refused', outcome, destination })
    } else {
      const result = { ...attempt, outcome: outcome.kind }
      if (outcome.kind === 'connected') {
        remember(null)
      }
      setView({ kind: 'attempt', attempt: result })
    }
  }

  async function check() {
    if (view.kind !== 'attempt' || !client || work.current) {
      return
    }
    await checkJiraSetupStatus(client, ownsSelection, view.attempt, work, setStatus)
  }

  return {
    view,
    draft,
    unresolved,
    hostName,
    status,
    warnBeforeStartingOver,
    open: () => void begin(),
    close,
    edit,
    submit,
    check,
    /** After a check finds a saved connection: forget the attempt without claiming it saved anything. */
    done: () => {
      if (view.kind !== 'attempt' || status !== 'present' || work.current) {
        return false
      }
      remember(null)
      close()
      return true
    },
    startNew: () => {
      if (warnBeforeStartingOver) {
        // The unresolved record stays until a new token is handed off.
        void begin(true)
      } else {
        setWarnBeforeStartingOver(true)
      }
    }
  }
}
