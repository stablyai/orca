import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { ConnectionPresentationModel } from '../../screen-state/use-mobile-tasks-connection-presentation'
import type { Translate } from '../../../i18n/mobile-i18n'
import { loadErrorLine } from '../../../components/feedback/load-error-description'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { TrackerAccountDestinationError } from '../../task-list/tracker-account-host'
import { isAnswerLost } from '../../../transport/rpc/host-answer-lost'
import { randomV4Uuid } from '../../../platform/random-v4-uuid'
import { recoverJiraAccount, usableJiraSite, type JiraLogin } from './jira-mobile-connection'
import { JiraConnectRefusedError } from './mobile-jira-operations'

const EMPTY_DRAFT = { siteUrl: '', email: '', apiToken: '' }

/** A login the computer saved, or may have saved before its answer was lost. */
type SentLogin = JiraLogin & { saved: boolean; clientWriteId?: string; knownUnusable?: boolean }

const connectErrorLine = (err: unknown, t: Translate): string =>
  err instanceof JiraConnectRefusedError
    ? t(
        'tasks.jiraConnect.serverNeedsUpdate',
        'This server needs an Orca update first. Connect Jira in Orca desktop instead.'
      )
    : err instanceof Error && err.message
      ? loadErrorLine(err, t)
      : t('tasks.jiraConnect.failed', 'Connection failed')

export type JiraConnectFormModel = Pick<
  ConnectionPresentationModel,
  | 'client'
  | 'clientRef'
  | 'connectJiraAccount'
  | 'hostId'
  | 'jiraAccountBindingRef'
  | 'jiraConnection'
  | 'refreshJiraConnection'
  | 'setError'
  | 'setJiraConnection'
  | 'setShowFilterSheet'
  | 'setShowJiraConnect'
  | 'showJiraConnect'
  | 'tasksSupported'
  | 'taskUiReady'
>

/** The typed credentials and the one connect attempt under way. An answer that comes after the sheet hid, the text
 *  changed, or the phone moved to another computer, is dropped. */
export function useJiraConnectForm(model: JiraConnectFormModel, t: Translate) {
  const {
    client,
    clientRef,
    connectJiraAccount,
    hostId,
    jiraAccountBindingRef,
    jiraConnection,
    refreshJiraConnection,
    setError: setScreenError,
    setJiraConnection,
    setShowFilterSheet,
    setShowJiraConnect,
    showJiraConnect: visible,
    tasksSupported,
    taskUiReady
  } = model
  const attemptRef = useRef(0)
  const [draft, setDraft] = useState(EMPTY_DRAFT)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState('')
  const [savedTarget, setSavedTarget] = useState<{ target?: RpcClient } | null>(null)
  const [sent, setSent] = useState<SentLogin | null>(null)
  const shownUsable = sent?.knownUnusable && usableJiraSite(jiraConnection, sent)
  const signedIn = Boolean(sent?.saved || shownUsable)
  // Discard typed credentials whenever the sheet hides, reopens, or switches paired host. A reconnect keeps them.
  const [drawerContext, setDrawerContext] = useState(() => ({ visible, hostId, client }))
  const hostChanged = drawerContext.hostId !== hostId
  const clientChanged = drawerContext.client !== client
  if (drawerContext.visible !== visible || hostChanged || clientChanged) {
    if (visible || hostChanged || clientChanged) {
      setSavedTarget(null)
    }
    setDrawerContext({ visible, hostId, client })
    if (drawerContext.visible !== visible || hostChanged) {
      setDraft(EMPTY_DRAFT)
      setSent(null)
    }
    setError('')
    setConnecting(false)
  }
  useLayoutEffect(() => {
    return () => {
      attemptRef.current += 1
    }
  }, [visible, hostId])
  // From the current render, so a save whose connection was replaced still closes the form on its site.
  useLayoutEffect(() => {
    if (sent && signedIn) {
      jiraAccountBindingRef.current = null
      setJiraConnection((current) => {
        const site = usableJiraSite(current, sent)
        return site ? { ...current, selection: site.id } : current
      })
      setDraft(EMPTY_DRAFT)
      setShowJiraConnect(false)
    }
  }, [signedIn])
  const refreshLatest = useEffectEvent(() => refreshJiraConnection())
  const askedId = sent?.clientWriteId
  const askedClient = tasksSupported ? client : null
  useEffect(() => {
    if (!askedId || !askedClient) {
      return
    }
    const asking = new AbortController()
    const { signal } = asking
    void recoverJiraAccount(askedClient, askedId, signal, refreshLatest).then(
      (outcome) => {
        if (outcome !== null && !signal.aborted) {
          setSent((current) => current && { ...current, saved: true })
          // No target: like the question, its check follows the computer Tasks uses.
          setSavedTarget(outcome ? {} : null)
        }
      },
      (err: unknown) => {
        if (!signal.aborted && !isAnswerLost(err)) {
          setSent(null)
          setError(connectErrorLine(err, t))
        }
      }
    )
    return () => asking.abort()
  }, [askedId, askedClient])
  const ready =
    taskUiReady && Boolean(draft.siteUrl.trim() && draft.email.trim() && draft.apiToken.trim())
  const dirty =
    draft.siteUrl.trim() !== '' || draft.email.trim() !== '' || draft.apiToken.trim() !== ''
  const close = () => {
    if (!connecting) {
      jiraAccountBindingRef.current = null
      setDraft(EMPTY_DRAFT)
      setError('')
      setShowJiraConnect(false)
    }
  }
  const edit = (field: keyof typeof EMPTY_DRAFT) => (next: string) => {
    attemptRef.current += 1
    setConnecting(false)
    setSent(null)
    setDraft((current) => ({ ...current, [field]: next }))
    setError('')
  }
  const connect = async () => {
    if (!ready || connecting) {
      return
    }
    const attempt = ++attemptRef.current
    const login = { siteUrl: draft.siteUrl.trim(), email: draft.email.trim() }
    // Without a readable status, a login that works later may have worked all along.
    const knownUnusable =
      !jiraConnection.unread &&
      !jiraConnection.unavailableReason &&
      !jiraConnection.credentialError &&
      !usableJiraSite(jiraConnection, login)
    const clientWriteId = randomV4Uuid()
    setSent(null)
    setConnecting(true)
    setError('')
    try {
      const outcome = await connectJiraAccount({
        ...login,
        apiToken: draft.apiToken.trim(),
        clientWriteId
      })
      if (attemptRef.current !== attempt) {
        return
      }
      setSent({ ...login, saved: true })
      if (outcome?.kind === 'saved-refresh-failed' && clientRef.current === client) {
        setSavedTarget({ target: outcome.target })
      }
    } catch (err) {
      if (attemptRef.current !== attempt) {
        return
      }
      if (isAnswerLost(err)) {
        setSent({ ...login, saved: false, clientWriteId, knownUnusable })
      }
      if (clientRef.current !== client) {
        return
      }
      if (err instanceof TrackerAccountDestinationError && err.requiresReopen) {
        jiraAccountBindingRef.current = null
        setDraft(EMPTY_DRAFT)
        setError('')
        setShowJiraConnect(false)
        setShowFilterSheet(false)
        setScreenError(err.message)
        return
      }
      setError(connectErrorLine(err, t))
    } finally {
      if (attemptRef.current === attempt) {
        setConnecting(false)
      }
    }
  }
  return {
    draft,
    edit,
    connecting,
    error,
    ready,
    dirty,
    close,
    connect,
    savedTarget,
    dismissSaved: () => setSavedTarget(null)
  }
}
