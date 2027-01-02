import { useState } from 'react'
import { readDurableDraftFields, useDurableDraftField } from '../../../drafts/durable-draft-fields'
import { draftTextHash } from '../../../drafts/durable-draft-rows'

/** An unsaved edit of a text on GitHub or GitLab: it waits through leaving, Cancel and the app being killed. */
export function usePrEditDraft(key: string | null, current: string) {
  const [keptAgainst, setKeptAgainst] = useDurableDraftField(key, 'against')
  const [keptText, setKeptText] = useDurableDraftField(key, 'text')
  // An edit typed against text that is still there comes back; once that text changes it would revert someone's edit.
  const [base] = useState(current)
  // A fingerprint, never empty, so an emptied text still marks an edit (an empty field is no field).
  const [against] = useState(() => draftTextHash(base))
  return {
    base,
    draft: keptAgainst === against ? keptText : base,
    setDraft: (text: string) => {
      const edited = text !== base
      setKeptText(edited ? text : '')
      setKeptAgainst(edited ? against : '')
    },
    /** Only the saved edit; one typed since in a reopened editor, or still to be read, stays. */
    clearSaved: (sent: string) => {
      const kept = key === null ? {} : readDurableDraftFields(key)
      if (kept.against === against && (kept.text ?? '') === sent) {
        setKeptText('')
        setKeptAgainst('')
      }
    }
  }
}
