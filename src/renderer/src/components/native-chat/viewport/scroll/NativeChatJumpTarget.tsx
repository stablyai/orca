import { createContext, useContext, useState, type ReactNode } from 'react'
import { cn } from '@/lib/class-names'
import { NativeChatInSubagentSheet } from '../../subagents/native-chat-subagent-sheet-context'

const Target = createContext<HTMLDivElement | null>(null)
const SetTarget = createContext<React.RefCallback<HTMLDivElement> | null>(null)

/** One slot per pane. A worker notice or Find may sit between its header and transcript. */
export function NativeChatJumpProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [target, setTarget] = useState<HTMLDivElement | null>(null)
  return (
    <SetTarget value={setTarget}>
      <Target value={target}>{children}</Target>
    </SetTarget>
  )
}

export function NativeChatJumpTarget({ searching }: { searching: boolean }): React.JSX.Element {
  const ref = useContext(SetTarget)
  return (
    <div
      ref={ref}
      className={cn(
        'pointer-events-auto absolute top-1/2 left-2 -translate-y-1/2',
        searching && '@max-[20rem]/bot-chat-header:hidden'
      )}
    />
  )
}

export function useNativeChatJumpTarget(): HTMLDivElement | null {
  const inSheet = useContext(NativeChatInSubagentSheet)
  const target = useContext(Target)
  return inSheet ? null : target
}
