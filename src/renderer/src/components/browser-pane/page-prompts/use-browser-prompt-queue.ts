import { useCallback, useEffect, useRef, useState } from 'react'
import { appStoreActions } from '@/store/actions'

/** One kind of question main asks and waits on. Keep it outside the component: a new object subscribes again. */
export type BrowserPromptSource<Request, Answer> = {
  /** Starts listening; returns what stops it. */
  listen: (
    onRequest: (request: Request) => void,
    onClosed: (requestId: string) => void
  ) => () => void
  /** Resolves false when main did not take the answer. */
  send: (request: Request, answer: Answer) => Promise<boolean>
  refusal: Answer
}

type BrowserPromptQueue<Request, Answer> = {
  activeRequest: Request | null
  hasOpened: boolean
  respondingRequestId: string | null
  failed: boolean
  respond: (answer: Answer) => void
}

/** Shows main's questions one at a time, oldest first; any still open when the dialog unmounts are refused. */
export function useBrowserPromptQueue<Request extends { requestId: string }, Answer>(
  source: BrowserPromptSource<Request, Answer>
): BrowserPromptQueue<Request, Answer> {
  const [requests, setRequests] = useState<Request[]>([])
  const [respondingRequestId, setRespondingRequestId] = useState<string | null>(null)
  const [failedRequestId, setFailedRequestId] = useState<string | null>(null)
  const [hasOpened, setHasOpened] = useState(false)
  const requestsRef = useRef(requests)
  const setContextualToursBlockingSurfaceVisible =
    appStoreActions.setContextualToursBlockingSurfaceVisible
  const activeRequest = requests[0] ?? null

  useEffect(() => {
    requestsRef.current = requests
  }, [requests])

  const removeRequest = useCallback((requestId: string) => {
    setRequests((current) => current.filter((request) => request.requestId !== requestId))
    setRespondingRequestId((current) => (current === requestId ? null : current))
  }, [])

  useEffect(() => {
    const stopListening = source.listen((request) => {
      setHasOpened(true)
      setRequests((current) => [...current, request])
    }, removeRequest)
    return () => {
      stopListening()
      for (const request of requestsRef.current) {
        void source.send(request, source.refusal).catch(() => {})
      }
    }
  }, [removeRequest, source])

  useEffect(() => {
    setContextualToursBlockingSurfaceVisible(activeRequest !== null)
    return () => setContextualToursBlockingSurfaceVisible(false)
  }, [activeRequest, setContextualToursBlockingSurfaceVisible])

  const respond = useCallback(
    (answer: Answer) => {
      const request = requestsRef.current[0]
      if (!request || respondingRequestId === request.requestId) {
        return
      }
      setRespondingRequestId(request.requestId)
      setFailedRequestId(null)
      void source
        .send(request, answer)
        .catch(() => false)
        .then((taken) => {
          // An unanswered request ends as a refusal in main, so backing out never keeps the dialog.
          if (taken || answer === source.refusal) {
            removeRequest(request.requestId)
          } else {
            setRespondingRequestId(null)
            setFailedRequestId(request.requestId)
          }
        })
    },
    [removeRequest, respondingRequestId, source]
  )

  return {
    activeRequest,
    hasOpened,
    respondingRequestId,
    failed: activeRequest !== null && failedRequestId === activeRequest.requestId,
    respond
  }
}
