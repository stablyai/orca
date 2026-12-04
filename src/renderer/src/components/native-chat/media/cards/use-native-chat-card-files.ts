// Card files (`::orca-ui{file="…"}`) read from the chat's scratch folder on its host, through the
// same bounded read visuals use. `read` changes identity when a file arrives, so cards rebuild.

import { useCallback, useEffect, useRef, useState } from 'react'
import { readNativeChatVisual } from '../visuals/native-chat-visual-read-client'
import type { NativeChatVisualOwner } from '../visuals/native-chat-visual-owner'

export function useNativeChatCardFiles(owner: NativeChatVisualOwner | null): {
  read: (file: string) => string | null | undefined
} {
  const [contents, setContents] = useState<ReadonlyMap<string, string | null>>(new Map())
  const asked = useRef(new Set<string>())
  const ownerRef = useRef(owner)
  ownerRef.current = owner
  const sessionId = owner?.sessionId ?? null

  useEffect(() => {
    asked.current = new Set()
    setContents(new Map())
  }, [sessionId])

  const fetchFile = useCallback((file: string) => {
    const current = ownerRef.current
    if (!current || asked.current.has(file)) {
      return
    }
    asked.current.add(file)
    void readNativeChatVisual({ target: current.target, sessionId: current.sessionId, file }).then(
      (outcome) =>
        setContents((map) => new Map(map).set(file, outcome.ok ? outcome.document.html : null))
    )
  }, [])

  const read = useCallback(
    (file: string): string | null | undefined => {
      if (contents.has(file)) {
        return contents.get(file)
      }
      // Asked once per chat; the answer lands in state and rebuilds the cards.
      queueMicrotask(() => fetchFile(file))
      return undefined
    },
    [contents, fetchFile]
  )
  return { read }
}
