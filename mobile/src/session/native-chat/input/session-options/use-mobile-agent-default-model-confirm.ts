import { useCallback, useEffect, useRef, useState } from 'react'

export type MobileAgentDefaultModelPrompt = { model: string; answer: (agreed: boolean) => void }

/** Asks before a model pick the agent also saves as its own default; leaving the chat declines. */
export function useMobileAgentDefaultModelConfirm(sessionId: string | null): {
  confirmAgentDefault: (model: string) => Promise<boolean>
  agentDefaultPrompt: MobileAgentDefaultModelPrompt | null
} {
  const [prompt, setPrompt] = useState<MobileAgentDefaultModelPrompt | null>(null)
  const open = useRef<MobileAgentDefaultModelPrompt | null>(null)
  const confirmAgentDefault = useCallback((model: string) => {
    open.current?.answer(false)
    return new Promise<boolean>((resolve) => {
      const next: MobileAgentDefaultModelPrompt = {
        model,
        answer: (agreed) => {
          if (open.current === next) {
            open.current = null
            setPrompt(null)
          }
          resolve(agreed)
        }
      }
      open.current = next
      setPrompt(next)
    })
  }, [])
  useEffect(() => () => open.current?.answer(false), [sessionId])
  return { confirmAgentDefault, agentDefaultPrompt: prompt }
}
