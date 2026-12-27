import type { ReactNode, RefObject } from 'react'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import type { NativeChatComposerDraftImage } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { StartPageContactsProps } from './start-page-contact-choices'
import type { StartPageTaskBoxProps } from './StartPageTaskBox'

/** What the start page adds to the create form. */
export type StartPageComposerProps = {
  /** Create opens a thread where one can start already, so there is nothing to name. */
  startsThread: boolean
  /** Opened from the thread list, where it starts a chat and the placement chip says where. */
  fullPage: boolean
  starting: boolean
  placement: ReactNode
  /** The bots and groups the agent menu lists too. */
  contacts: StartPageContactsProps
  /** Set once one is picked: it stands in for the project, the workspace and the agent. */
  contact: { name: string; agent: TuiAgent | null; unavailable: boolean } | null
  /** Where the finished task goes for the create to read. */
  prompt: {
    value: string
    onChange: (value: string, images: readonly NativeChatComposerDraftImage[]) => void
  }
  task: {
    render: (props: StartPageTaskBoxProps) => ReactNode
    box: RefObject<NativeChatComposerHandle | null>
    hasTask: boolean
    worktreeId: string | undefined
    holdsFiles: boolean
  }
  /** The chat's model pill; undefined where no chat would open. */
  modelPill: { model: string; options: string } | undefined
  /** What a plain terminal runs first; null where a create cannot pass one on. */
  command: { value: string; onChange: (value: string) => void } | null
  /** The name row is there once it holds something, or was asked for. */
  showsName: boolean
  /** Off where there is only this machine to run on. */
  showsHost: boolean
  /** The search for an issue, PR or branch to start from; null where there is none to find. */
  source: {
    linked: boolean
    /** `typed` came from a # in the task, which a cancelled search gives back. */
    browse: (typed: boolean) => void
    /** Set while the search is open: leaves everything as it was before it. */
    cancel: ((literal?: string) => void) | null
  } | null
  /** Counts requests to start from an issue, PR or branch; 0 keeps the source tabs away. */
  sourceRequest: number
  /** Lets the project chip be cleared, where a thread can start without one. */
  noProject: { selected: boolean; onSelect: () => void } | null
}
