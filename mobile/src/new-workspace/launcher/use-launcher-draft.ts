import { useDurableDraftField } from '../../drafts/durable-draft-fields'
import { durableDraftRowKey } from '../../drafts/durable-draft-rows'
import { recordTerminalInputHistory } from '../../terminal/history/terminal-input-history'

/** The typed task's row, which words dictated after the launcher closed also go to. */
export const launcherDraftField = (hostId: string | undefined) => ({
  key: durableDraftRowKey('workspaceCreate', '', hostId ?? ''),
  field: 'prompt'
})

/** What was typed, kept per desktop until it is sent, and read only once the form shows. */
export function useLauncherDraft(hostId: string | undefined, visible: boolean) {
  // The host is in the key because the tablet sidebar's native host list has no shell to bind it.
  const task = launcherDraftField(hostId)
  const key = visible ? task.key : null
  const [note, setNote] = useDurableDraftField(key, 'note')
  const [prompt, setPrompt] = useDurableDraftField(key, task.field)
  return {
    note,
    setNote,
    prompt,
    setPrompt,
    // Text typed since this one was sent stays.
    clearSentPrompt: (sent: string) => {
      // An older server can't say an agent missed its task, so it stays in the input history, as a chat's does.
      recordTerminalInputHistory(sent.trim(), 'chat')
      setPrompt((current) => (current.trim() === sent.trim() ? '' : current))
    }
  }
}
