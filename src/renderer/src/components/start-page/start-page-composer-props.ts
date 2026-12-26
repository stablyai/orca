import type { ReactNode, RefObject } from 'react'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import type { StartPageTaskBoxProps } from './StartPageTaskBox'

/** What the start page adds to the create form. */
export type StartPageComposerProps = {
  /** Create opens a thread where one can start already, so there is nothing to name. */
  startsThread: boolean
  starting: boolean
  placement: ReactNode
  /** Where the finished task goes for the create to read. */
  prompt: { value: string; onChange: (value: string) => void }
  task: {
    render: (props: StartPageTaskBoxProps) => ReactNode
    box: RefObject<NativeChatComposerHandle | null>
    hasTask: boolean
    worktreeId: string | undefined
  }
  /** What a plain terminal runs first; null where a create cannot pass one on. */
  command: { value: string; onChange: (value: string) => void } | null
  /** Counts requests to start from an issue, PR or branch; 0 keeps the source tabs away. */
  sourceRequest: number
  /** The project chip's "No project" row, where a thread can start without one. */
  noProject: { selected: boolean; onSelect: () => void } | null
  /** Set while another thread works in the chosen workspace. */
  onUseNewWorkspace: (() => void) | null
}
