import { useLayoutEffect, useRef, useState } from 'react'
import type {
  JiraSetupDestination,
  JiraSetupOpen
} from '../../../../../src/shared/work-items/jira-mobile-setup'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { useRpcClientContext } from '../../../transport/connection/client-context'
import {
  JiraSetupRoute,
  JiraSetupUnavailable,
  type JiraSetupDraft,
  type JiraSetupOutcome
} from './jira-setup-transport'

const emptyDraft: JiraSetupDraft = { siteUrl: '', email: '', apiToken: '' }

type Attempt = {
  installationId: string
  destination: JiraSetupDestination
  outcome: 'unknown' | 'connected'
}

type View =
  | { kind: 'closed' | 'opening' }
  | { kind: 'form'; destination: JiraSetupOpen; stage: 'editing' | 'preparing' | 'sending' }
  | {
      kind: 'refused'
      outcome: Extract<JiraSetupOutcome, { reason: string }>
      destination?: JiraSetupOpen
    }
  | { kind: 'attempt'; attempt: Attempt }

type StatusCheck = 'idle' | 'checking' | 'present' | 'absent' | 'failed'

type Work = { route: JiraSetupRoute; busy: boolean; handedOff: boolean }

export function useMobileJiraSetup(
  hostId: string | undefined,
  client: RpcClient | null,
  active: boolean
) {
  const clients = useRpcClientContext()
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
  const [status, setStatus] = useState<StatusCheck>('idle')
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

  function remember(attempt: Attempt | null) {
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
      opening = {
        route: new JiraSetupRoute(client, ownsSelection, () => {
          if (work.current === opening) {
            discardDraft()
            if (!opening?.handedOff) {
              work.current = null
              setView({
                kind: 'refused',
                outcome: { kind: 'nothing-sent', reason: 'jira_setup_destination_changed' }
              })
            }
          }
        }),
        busy: false,
        handedOff: false
      }
      work.current = opening
      const destination = await opening.route.open()
      if (work.current === opening && opening.route.current()) {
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
            reason: error instanceof JiraSetupUnavailable ? error.reason : 'jira_setup_unavailable'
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
    discardDraft()
    if ('reason' in outcome) {
      if (pending.handedOff) {
        remember(null)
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
    const { attempt } = view
    let checking: Work | undefined
    setStatus('checking')
    try {
      checking = {
        route: new JiraSetupRoute(client, ownsSelection, () => {
          if (work.current === checking) {
            setStatus('failed')
          }
        }),
        busy: true,
        handedOff: false
      }
      work.current = checking
      if (checking.route.installationId !== attempt.installationId) {
        throw new JiraSetupUnavailable('jira_setup_destination_changed')
      }
      const destination = await checking.route.open()
      if (
        destination.executionHost !== attempt.destination.executionHost ||
        destination.source.sourceId !== attempt.destination.source.sourceId
      ) {
        throw new JiraSetupUnavailable('jira_setup_destination_changed')
      }
      const observed = await checking.route.status(destination)
      if (work.current === checking && checking.route.current()) {
        setStatus(observed.credentialError ? 'failed' : observed.connected ? 'present' : 'absent')
      }
    } catch {
      if (!checking || work.current === checking) {
        setStatus('failed')
      }
    } finally {
      if (checking && work.current === checking) {
        checking.route.close()
        work.current = null
      }
    }
  }

  return {
    view,
    draft,
    unresolved,
    status,
    warnBeforeStartingOver,
    open: () => void begin(),
    close,
    edit,
    submit,
    check,
    startNew: () => {
      if (warnBeforeStartingOver) {
        remember(null)
        void begin(true)
      } else {
        setWarnBeforeStartingOver(true)
      }
    }
  }
}
