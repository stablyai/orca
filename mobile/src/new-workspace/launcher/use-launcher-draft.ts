import { translate } from '../../i18n/mobile-i18n'
import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from 'react'
import { useAppLeavesForeground } from '../../mobile-web-shell/session/use-app-leaves-foreground'
import { onPageAppInactive } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive'
import {
  persistDurableDraftFields,
  loadDurableDraftFields,
  readDurableDraftFields,
  useDurableDraftField
} from '../../drafts/durable-draft-fields'
import { durableDraftRowKey, flushPendingDraftRow } from '../../drafts/durable-draft-rows'
import type { ComposerSourceState } from '../source-selection/use-composer-source-state'
import {
  hasDraftContent,
  recoverCutOffSends,
  sendLauncherDraft,
  type LauncherSend
} from './launcher-sent-drafts'
import {
  clearLauncherStart,
  forgetClearedLauncherStart,
  launcherStartKey
} from './launcher-start-id'
import { recordTerminalInputHistory } from '../../terminal/history/terminal-input-history'

/** The typed task's row, which words dictated after the launcher closed also go to. */
export const launcherDraftField = (hostId: string | undefined, scope: string) => ({
  key: durableDraftRowKey(hostId ?? '', 'workspaceCreate', scope, hostId ?? ''),
  field: 'prompt'
})

/** Whether something typed for this computer is still unsent. */
export async function hasLauncherText(hostId: string): Promise<boolean> {
  const { key } = launcherDraftField(hostId, '')
  if (await loadDurableDraftFields(key, hostId)) {
    recoverCutOffSends({ key, hostId })
  }
  return hasDraftContent(readDurableDraftFields(key))
}

export function useHasLauncherText(hostId: string): boolean {
  const { key, field } = launcherDraftField(hostId, '')
  const [prompt] = useDurableDraftField(key, field, hostId)
  const [note] = useDurableDraftField(key, 'note', hostId)
  const [attachments] = useDurableDraftField(key, 'attachments', hostId)
  return hasDraftContent({ prompt, note, attachments })
}

/** Again whenever a send still running may have been cut off since. */
function keepRecoveringSends(row: Parameters<typeof recoverCutOffSends>[0]): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const recover = () => {
    const retryIn = recoverCutOffSends(row)
    timer = retryIn === undefined ? undefined : setTimeout(recover, retryIn)
  }
  recover()
  return () => clearTimeout(timer)
}

/** What was typed, kept per desktop until it is sent, and read only once the form shows. */
export function useLauncherDraft(hostId: string | undefined, visible: boolean, scope: string) {
  // The host is in the key because the tablet sidebar's native host list has no shell to bind it.
  const task = useMemo(() => launcherDraftField(hostId, scope), [hostId, scope])
  const key = visible ? task.key : null
  const [note, setNote] = useDurableDraftField(key, 'note', hostId)
  const [prompt, setPromptField] = useDurableDraftField(key, task.field, hostId)
  const setPrompt = useCallback(
    (update: SetStateAction<string>) => {
      if (!key) {
        setPromptField(update)
        return
      }
      const current = readDurableDraftFields(key).prompt ?? ''
      const next = typeof update === 'function' ? update(current) : update
      if (!next.trim() && current.trim()) {
        forgetClearedLauncherStart(key, 'prompt')
      }
      setPromptField(next)
    },
    [key, setPromptField]
  )
  const [attachments, setAttachmentsField] = useDurableDraftField(key, 'attachments', hostId)
  const setAttachments = useCallback(
    (update: SetStateAction<string>) => {
      if (!key) {
        setAttachmentsField(update)
        return
      }
      const current = readDurableDraftFields(key).attachments ?? ''
      const next = typeof update === 'function' ? update(current) : update
      if (!next && current) {
        forgetClearedLauncherStart(key, 'attachments')
      }
      setAttachmentsField(next)
    },
    [key, setAttachmentsField]
  )
  // Kept after a send, so the next opening starts on the last pick.
  const [agentChoice, setAgentChoice] = useDurableDraftField(key, 'agentChoice', hostId)
  const [botChoice, setBotChoice] = useDurableDraftField(key, 'botChoice', hostId)
  // The computer picked last, of those this one reaches.
  const [runHost, setRunHost] = useDurableDraftField(key, 'runHost', hostId)
  // Unsent text keeps the project it was written for.
  const [project, setProject] = useDurableDraftField(key, 'project', hostId)
  // And the workspace.
  const [place, setPlace] = useDurableDraftField(key, 'place', hostId)
  const shownPlace = useRef('')
  // Set while the last pick was to have no project.
  const [noProject, setNoProject] = useDurableDraftField(key, 'noProject', hostId)
  // How a create ended after the launcher closed.
  const [notice, setNotice] = useDurableDraftField(key, 'notice', hostId)
  const [status, setStatus] = useState<'loading' | 'loaded' | 'failed'>('loading')
  const [attempt, setAttempt] = useState(0)
  useAppLeavesForeground(() => {
    if (key) {
      flushPendingDraftRow(key)
      flushPendingDraftRow(launcherStartKey(key))
    }
  })
  useEffect(() => {
    if (!key) {
      return
    }
    const startKey = launcherStartKey(key)
    let stale = false
    let stopRecovering: (() => void) | undefined
    void loadDurableDraftFields(startKey, hostId, attempt ? 'retry' : undefined)
    void loadDurableDraftFields(key, hostId, attempt ? 'retry' : undefined).then((loaded) => {
      if (loaded && !stale) {
        stopRecovering = keepRecoveringSends({ key, hostId })
        forgetClearedLauncherStart(key)
      }
      if (!stale) {
        setStatus(loaded ? 'loaded' : 'failed')
      }
    })
    const flush = () => {
      flushPendingDraftRow(key)
      flushPendingDraftRow(startKey)
    }
    const unsubscribe = onPageAppInactive(flush)
    return () => {
      stale = true
      stopRecovering?.()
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
    runHost,
    setRunHost,
    project,
    setProject,
    place,
    setPlace,
    /** The one shown now, for what is typed or sent there. */
    shownPlace,
    noProject,
    setNoProject,
    notice,
    clearNotice: () => {
      if (notice) {
        setNotice('')
      }
    },
    /** For a create that outlives the launcher; `settleDraft` is for one it waits for. */
    sendDraft: (
      withPrompt: boolean,
      withNote: boolean,
      checkout?: string,
      source?: ComposerSourceState | null
    ): LauncherSend | undefined =>
      key
        ? sendLauncherDraft(
            { key, hostId },
            {
              note: withNote ? note : '',
              prompt: withPrompt ? prompt : '',
              attachments: withPrompt ? attachments : ''
            },
            checkout,
            source,
            shownPlace.current
          )
        : undefined,
    note,
    setNote,
    prompt,
    setPrompt,
    // Navigation may replace the document before a deferred save or clear reaches the device.
    settleDraft: async (promptSent: boolean, noteSent = false) => {
      if (!key || (!note && !prompt && !attachments)) {
        return
      }
      const clearsPrompt = promptSent && Boolean(prompt.trim() || attachments)
      if (clearsPrompt) {
        const clearStart = () => clearLauncherStart(key)
        const startCleared = (await clearStart()) || (await clearStart())
        if (!startCleared) {
          return translate(
            'newWorkspace.launcher.draftSaveFailed',
            'Couldn’t save draft changes. Check the workspace before sending again.'
          )
        }
      }
      if (noteSent && note.trim()) {
        setNote((current) => (current === note ? '' : current))
      }
      if (promptSent && attachments) {
        setAttachmentsField((current) => (current === attachments ? '' : current))
      }
      if (promptSent && prompt.trim()) {
        recordTerminalInputHistory(prompt.trim(), 'chat')
        setPromptField((current) => (current === prompt ? '' : current))
      }
      const save = () =>
        persistDurableDraftFields(key, [
          'agentChoice',
          'botChoice',
          'runHost',
          'project',
          'place',
          'noProject',
          'notice',
          'sending',
          'start'
        ])
      const saved = (await save()) || (await save())
      if (!saved) {
        return translate(
          'newWorkspace.launcher.draftSaveFailed',
          'Couldn’t save draft changes. Check the workspace before sending again.'
        )
      }
      return undefined
    }
  }
}
