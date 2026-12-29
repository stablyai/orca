import { translate } from '../../i18n/mobile-i18n'
import { useEffect, useMemo, useState } from 'react'
import { useAppLeavesForeground } from '../../mobile-web-shell/session/use-app-leaves-foreground'
import { onPageAppInactive } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive'
import {
  persistDurableDraftFields,
  loadDurableDraftFields,
  useDurableDraftField
} from '../../drafts/durable-draft-fields'
import { durableDraftRowKey, flushPendingDraftRow } from '../../drafts/durable-draft-rows'
import { recordTerminalInputHistory } from '../../terminal/history/terminal-input-history'

/** The typed task's row, which words dictated after the launcher closed also go to. */
const launcherDraftField = (hostId: string | undefined, scope: string) => ({
  key: durableDraftRowKey('workspaceCreate', scope, hostId ?? ''),
  field: 'prompt'
})

/** What was typed, kept per desktop until it is sent, and read only once the form shows. */
export function useLauncherDraft(hostId: string | undefined, visible: boolean, scope: string) {
  // The host is in the key because the tablet sidebar's native host list has no shell to bind it.
  const task = useMemo(() => launcherDraftField(hostId, scope), [hostId, scope])
  const key = visible ? task.key : null
  const [note, setNote] = useDurableDraftField(key, 'note', hostId)
  const [prompt, setPrompt] = useDurableDraftField(key, task.field, hostId)
  const [attachments, setAttachments] = useDurableDraftField(key, 'attachments', hostId)
  // Kept after a send, so the next opening starts on the last pick.
  const [agentChoice, setAgentChoice] = useDurableDraftField(key, 'agentChoice', hostId)
  const [botChoice, setBotChoice] = useDurableDraftField(key, 'botChoice', hostId)
  const [status, setStatus] = useState<'loading' | 'loaded' | 'failed'>('loading')
  const [attempt, setAttempt] = useState(0)
  useAppLeavesForeground(() => {
    if (key) {
      flushPendingDraftRow(key)
    }
  })
  useEffect(() => {
    if (!key) {
      return
    }
    let stale = false
    void loadDurableDraftFields(key, hostId, attempt ? 'retry' : undefined).then((loaded) => {
      if (!stale) {
        setStatus(loaded ? 'loaded' : 'failed')
      }
    })
    const flush = () => flushPendingDraftRow(key)
    const unsubscribe = onPageAppInactive(flush)
    return () => {
      stale = true
      unsubscribe()
      flush()
    }
  }, [key, hostId, attempt])
  return {
    task,
    status,
    retry: () => {
      setStatus('loading')
      setAttempt((n) => n + 1)
    },
    knownEmpty:
      key !== null && status === 'loaded' && !note.trim() && !prompt.trim() && !attachments,
    attachments,
    setAttachments,
    agentChoice,
    setAgentChoice,
    botChoice,
    setBotChoice,
    note,
    setNote,
    prompt,
    setPrompt,
    // Navigation may replace the document before a deferred save or clear reaches the device.
    settleDraft: async (promptSent: boolean, noteSent = false) => {
      if (!key || (!note && !prompt && !attachments)) {
        return
      }
      if (noteSent && note.trim()) {
        setNote((current) => (current === note ? '' : current))
      }
      if (promptSent && attachments) {
        setAttachments((current) => (current === attachments ? '' : current))
      }
      if (promptSent && prompt.trim()) {
        recordTerminalInputHistory(prompt.trim(), 'chat')
        setPrompt((current) => (current === prompt ? '' : current))
      }
      const save = () => persistDurableDraftFields(key, ['agentChoice', 'botChoice'])
      if (!(await save()) && !(await save())) {
        return translate(
          'newWorkspace.launcher.draftSaveFailed',
          'Couldn’t save draft changes. Check the workspace before sending again.'
        )
      }
      return undefined
    }
  }
}
