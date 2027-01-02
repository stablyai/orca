import { useLayoutEffect, useRef, useState } from 'react'
import type { ConnectionPresentationModel } from '../../screen-state/use-mobile-tasks-connection-presentation'
import type { Translate } from '../../../i18n/mobile-i18n'
import { loadErrorLine } from '../../../components/feedback/load-error-description'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { TrackerAccountDestinationError } from '../../task-list/tracker-account-host'
import { JiraConnectRefusedError } from './mobile-jira-operations'

const EMPTY_DRAFT = { siteUrl: '', email: '', apiToken: '' }

export type JiraConnectFormModel = Pick<
  ConnectionPresentationModel,
  | 'client'
  | 'connectJiraAccount'
  | 'hostId'
  | 'jiraAccountBindingRef'
  | 'setError'
  | 'setShowFilterSheet'
  | 'setShowJiraConnect'
  | 'showJiraConnect'
  | 'taskUiReady'
>

/** The typed credentials and the one connect attempt under way. An answer that comes after the sheet hid, or after
 *  the phone moved to another computer, is dropped. */
export function useJiraConnectForm(model: JiraConnectFormModel, t: Translate) {
  const {
    client,
    connectJiraAccount,
    hostId,
    jiraAccountBindingRef,
    setError: setScreenError,
    setShowFilterSheet,
    setShowJiraConnect,
    showJiraConnect: visible,
    taskUiReady
  } = model
  const attemptRef = useRef(0)
  const [draft, setDraft] = useState(EMPTY_DRAFT)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState('')
  const [savedTarget, setSavedTarget] = useState<RpcClient | null>(null)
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
    }
    setError('')
    setConnecting(false)
  }
  useLayoutEffect(() => {
    return () => {
      attemptRef.current += 1
    }
  }, [visible, hostId, client])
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
    if (jiraAccountBindingRef.current) {
      jiraAccountBindingRef.current.pending = undefined
    }
    setDraft((current) => ({ ...current, [field]: next }))
    setError('')
  }
  const connect = async () => {
    if (!ready || connecting) {
      return
    }
    if (jiraAccountBindingRef.current) {
      jiraAccountBindingRef.current.pending = undefined
    }
    const attempt = ++attemptRef.current
    setConnecting(true)
    setError('')
    try {
      const outcome = await connectJiraAccount({
        siteUrl: draft.siteUrl.trim(),
        email: draft.email.trim(),
        apiToken: draft.apiToken.trim()
      })
      if (attemptRef.current !== attempt) {
        return
      }
      jiraAccountBindingRef.current = null
      setDraft(EMPTY_DRAFT)
      setShowJiraConnect(false)
      if (outcome?.kind === 'saved-refresh-failed') {
        setSavedTarget(outcome.target)
      }
    } catch (err) {
      if (attemptRef.current !== attempt) {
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
      setError(
        err instanceof JiraConnectRefusedError
          ? t(
              'tasks.jiraConnect.serverNeedsUpdate',
              'This server needs an Orca update first. Connect Jira in Orca desktop instead.'
            )
          : err instanceof Error && err.message
            ? loadErrorLine(err, t)
            : t('tasks.jiraConnect.failed', 'Connection failed')
      )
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
