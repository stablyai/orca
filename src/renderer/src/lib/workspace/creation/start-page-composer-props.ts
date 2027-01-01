import type { ReactNode, Ref, RefObject } from 'react'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import type {
  NativeChatComposerDraft,
  NativeChatComposerDraftImage
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { StepEffort } from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import type { SessionOptionDescriptor } from '#shared/native-chat/input/native-chat-session-options'
import type { LinkedPromptSource } from './linked-prompt-source'
import type { StartPageProjects } from './start-page-project-order'
import type { StartPageContact } from './start-page-contact-pick'
import type { StartPageHostUpdate } from './start-page-host-update'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

/** A plain tab opened from the page, which leaves the task as a draft. */
export type StartPageQuickTab = 'terminal' | 'file' | 'browser'

export type StartPageTaskBoxProps = {
  disabled: boolean
  agent: TuiAgent
  /** The bot or group being written to, in place of an agent. */
  contactName?: string
  /** Whose files and skills the task can name; a new workspace starts as a copy of the project's own. */
  worktreeId: string | undefined
  skillHostId?: ExecutionHostId | null
  skillRepoId?: string
  hostId?: ExecutionHostId | null
  /** No workspace says yet where files go, but it will be on this machine. */
  holdsFiles: boolean
  handle: Ref<NativeChatComposerHandle>
  agentPicker: ReactNode
  stepEffortRef: RefObject<StepEffort | null>
  /** Draws the + button, which also finds an issue, PR or branch to start from. */
  attach?: (attach: { disabled: boolean; onAttach: () => void }) => ReactNode
  /** # finds an issue or PR here. */
  findsSources: boolean
  linkedSource: LinkedPromptSource | null
  onUnlinkSource: () => void
  onCaret: (text: string, caret: number) => void
  primary: ReactNode
  /** Files go to another machine before the create, which waits for them. */
  onUploadingChange: (uploading: boolean) => void
  onUploadFailed?: () => void
  /** Creates with the finished text and images; false keeps the draft in the box. */
  onSend: (
    task: string,
    images: readonly NativeChatComposerDraftImage[],
    submitted: NativeChatComposerDraft
  ) => boolean
}

export type StartPageContactsProps = {
  /** Bots can be chatted with from here at all. */
  offered: boolean
  list: readonly StartPageContact[]
  pickedKey: string | null
  /** The page opened on it and nothing is written yet, so project shortcuts still apply. */
  remembered?: boolean
  onPick: (contact: StartPageContact | null) => void
}

/** What the source menu shows: what a # in the task finds, the + button's list, or a search. */
export type StartPageSourceMenuState =
  | { kind: 'typed'; from: number; to: number; query: string }
  | { kind: 'add'; attach: (() => void) | null }
  | { kind: 'search'; query: string }

/** A new workspace's own choices, which the placement chip shows inside its list. */
export type StartPageWorkspaceOptions = {
  open: boolean
  onToggle: () => void
  /** The branch it starts from, where the user chose one. */
  base: string | undefined
  /** Anything is chosen, the base included, so nothing is sent unseen. */
  changed: boolean
  /** Null while Create cannot go ahead. */
  onSubmit: (() => void) | null
  content: ReactNode
}

/** What the start page adds to the create form. */
export type StartPageComposerProps = {
  /** The page's opening order stays put while a different project is selected. */
  projectChips?: StartPageProjects
  showOnlySelectedProject?: boolean
  readWorkspaceChoices?: () => string
  /** Tells this page's picks from another's. */
  draftScopeKey: string
  /** Create opens a thread where one can start already, so there is nothing to name. */
  startsThread: boolean
  /** The sidebar lists threads alone, so it starts a chat and the placement chip says where. */
  threadListOnly: boolean
  starting: boolean
  /** The buttons that open a plain tab in place of starting the task. */
  quickOpen?: {
    disabled: boolean
    onOpen: (tab: StartPageQuickTab) => void
  }
  /** The task's files are on their way to the machine it runs on. */
  uploading: boolean
  placement: ((options: StartPageWorkspaceOptions) => ReactNode) | null
  /** The bots and groups the agent menu lists too. */
  contacts: StartPageContactsProps
  /** Set once one is picked: it stands in for the project, the workspace and the agent. */
  contact: { name: string; agent: TuiAgent | null; unavailable: boolean } | null
  /** Where the finished task goes for the create to read. */
  prompt: {
    value: string
    onChange: (
      value: string,
      images: readonly NativeChatComposerDraftImage[],
      submitted: NativeChatComposerDraft
    ) => void
  }
  task: {
    render: (props: StartPageTaskBoxProps) => ReactNode
    box: RefObject<NativeChatComposerHandle | null>
    hasTask: boolean
    worktreeId: string | undefined
    /** Whose skills it can name while there is no worktree; unknown for a new VM or a project group. */
    skillHostId?: ExecutionHostId | null
    skillRepoId?: string
    botMentionHostId?: ExecutionHostId | null
    /** The machine that will read the task's files. */
    hostId: ExecutionHostId | null | undefined
    holdsFiles: boolean
    onUploadingChange: (uploading: boolean) => void
    onUploadFailed?: () => void
  }
  /** The picked machine's Orca is too old for what this would start. */
  hostUpdate?: StartPageHostUpdate | null
  botMentionBlocked?: boolean
  /** The chat's model pill; undefined where no chat would open. */
  modelPill:
    | {
        model: string
        options: string
        chatModel?: SessionOptionDescriptor
        effort?: SessionOptionDescriptor
      }
    | undefined
  /** What a plain terminal runs first; null where a create cannot pass one on. */
  command: { value: string; onChange: (value: string) => void } | null
  /** The name row is there once it holds something, or was asked for. */
  showsName: boolean
  /** Off where there is only this machine to run on. */
  showsHost: boolean
  /** The search for an issue, PR or branch to start from; null where there is none to find. */
  source: {
    /** The linked issue or PR where the task names it; null once it is only in the name row. */
    inTask: LinkedPromptSource | null
    menu: StartPageSourceMenuState | null
    onMenuChange: (menu: StartPageSourceMenuState | null) => void
    /** A picked source starts a new workspace. */
    onPick: () => void
    onCleared: () => void
  } | null
  /** Lets the project chip be cleared, where a thread can start without one. */
  noProject: {
    selected: boolean
    /** Why a thread without a project cannot start here, once it was chosen. */
    blockedReason?: string | null
    onSelect: () => void
    /** The New Chat shortcut: an empty page goes back to the bot or group of the last chat. */
    onNewChat: () => void
  } | null
}
