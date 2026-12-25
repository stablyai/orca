import { useMemo } from 'react'
import { create } from 'zustand'

type UnsentComment = { text: string; sending: boolean }

// Session memory by review and box: switching workspaces unmounts the box that holds the text.
const useUnsentComments = create<Record<string, UnsentComment | undefined>>(() => ({}))

function setText(draftKey: string, text: string): void {
  const sending = useUnsentComments.getState()[draftKey]?.sending ?? false
  useUnsentComments.setState({ [draftKey]: { text, sending } })
}

/** Does nothing once the comment was sent and discarded. */
function setSending(draftKey: string, sending: boolean): void {
  const comment = useUnsentComments.getState()[draftKey]
  if (comment) {
    useUnsentComments.setState({ [draftKey]: { ...comment, sending } })
  }
}

function discard(draftKey: string): void {
  const { [draftKey]: _discarded, ...rest } = useUnsentComments.getState()
  useUnsentComments.setState(rest, true)
}

export function useHasUnsentReviewComment(draftKey: string): boolean {
  return useUnsentComments((comments) => comments[draftKey] !== undefined)
}

/** One comment box's text; `text` is undefined until something is typed, and again once discarded. */
export function useUnsentReviewComment(draftKey: string) {
  const comment = useUnsentComments((comments) => comments[draftKey])
  const actions = useMemo(
    () => ({
      setText: (text: string) => setText(draftKey, text),
      setSending: (sending: boolean) => setSending(draftKey, sending),
      discard: () => discard(draftKey)
    }),
    [draftKey]
  )
  return { text: comment?.text, sending: comment?.sending ?? false, ...actions }
}
