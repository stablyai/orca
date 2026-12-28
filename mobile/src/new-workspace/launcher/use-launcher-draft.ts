import { useDurableDraftField } from '../../drafts/durable-draft-fields'
import { durableDraftRowKey } from '../../drafts/durable-draft-rows'

/** What was typed, kept per desktop until it is sent, and read only once the form shows. */
export function useLauncherDraft(hostId: string | undefined, visible: boolean) {
  // The host is in the key because the tablet sidebar's native host list has no shell to bind it.
  const key = visible ? durableDraftRowKey('workspaceCreate', '', hostId ?? '') : null
  const [note, setNote] = useDurableDraftField(key, 'note')
  const [prompt, setPrompt] = useDurableDraftField(key, 'prompt')
  return {
    note,
    setNote,
    prompt,
    setPrompt,
    // Text typed since this one was sent stays.
    clearSentPrompt: (sent: string) =>
      setPrompt((current) => (current.trim() === sent.trim() ? '' : current))
  }
}
