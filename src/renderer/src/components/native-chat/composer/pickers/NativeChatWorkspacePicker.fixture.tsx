import { useMemo, useRef, useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type {
  WorkspacePickerRepoItem,
  WorkspacePickerWorktreeItem
} from '../../../../../../shared/bots/bot-workspace-picker-search'
import { repoMentionToken } from '../../../../../../shared/bots/bot-workspace-mention-context'
import { NativeChatWorkspacePickerContext } from '../../native-chat-room-context'
import type { NativeChatComposerInput } from '../editor/native-chat-composer-input'
import { NativeChatPromptEditor } from '../editor/NativeChatPromptEditor'
import { NativeChatWorkspacePickerMenu } from './NativeChatWorkspacePickerMenu'
import { useNativeChatWorkspaceCommand } from './use-native-chat-workspace-command'

const REPOS: WorkspacePickerRepoItem[] = [
  {
    id: 'r1',
    displayName: 'my-app',
    path: '/Users/dev/code/my-app',
    kind: 'git',
    hostId: 'local',
    isBoundProject: true,
    recentOrder: 0
  },
  {
    id: 'r2',
    displayName: 'api-gateway',
    path: '/Users/dev/code/platform/api-gateway',
    kind: 'git',
    hostId: 'local',
    recentOrder: 1
  },
  {
    id: 'r3',
    displayName: 'design-docs',
    path: '/Users/dev/notes/design-docs',
    kind: 'folder',
    hostId: 'local'
  }
]

const WORKTREES: WorkspacePickerWorktreeItem[] = [
  {
    id: 'r1::/Users/dev/code/my-app',
    repoId: 'r1',
    repoName: 'my-app',
    displayName: 'main',
    branch: 'main',
    path: '/Users/dev/code/my-app',
    isMainWorktree: true,
    hostId: 'local'
  },
  {
    id: 'r1::/Users/dev/code/my-app/.worktrees/feat-auth',
    repoId: 'r1',
    repoName: 'my-app',
    displayName: 'feat-auth',
    branch: 'feat/auth-refactor',
    path: '/Users/dev/code/my-app/.worktrees/feat-auth',
    hostId: 'local',
    recentOrder: 0
  },
  {
    id: 'r2::/Users/dev/code/platform/api-gateway/.worktrees/fix-rate-limit',
    repoId: 'r2',
    repoName: 'api-gateway',
    displayName: 'fix-rate-limit',
    branch: 'fix/rate-limit',
    path: '/Users/dev/code/platform/api-gateway/.worktrees/fix-rate-limit',
    hostId: 'local'
  }
]

function PickerHarness({ initialDraft }: { initialDraft: string }): React.JSX.Element {
  const [draft, setDraft] = useState(initialDraft)
  const [caret, setCaret] = useState(initialDraft.length)
  const [, setActiveSuggestion] = useState(0)
  const inputRef = useRef<NativeChatComposerInput>(null)
  const config = useMemo(
    () => ({
      enabled: true,
      hostId: 'local' as const,
      boundRepoIds: new Set(['r1']),
      repos: REPOS,
      worktrees: WORKTREES
    }),
    []
  )

  return (
    <NativeChatWorkspacePickerContext.Provider value={config}>
      <PickerInner
        draft={draft}
        caret={caret}
        inputRef={inputRef}
        setDraft={setDraft}
        setCaret={setCaret}
        setActiveSuggestion={setActiveSuggestion}
      />
    </NativeChatWorkspacePickerContext.Provider>
  )
}

function PickerInner({
  draft,
  caret,
  inputRef,
  setDraft,
  setCaret,
  setActiveSuggestion
}: {
  draft: string
  caret: number
  inputRef: React.RefObject<NativeChatComposerInput | null>
  setDraft: (v: string) => void
  setCaret: React.Dispatch<React.SetStateAction<number>>
  setActiveSuggestion: React.Dispatch<React.SetStateAction<number>>
}): React.JSX.Element {
  const workspace = useNativeChatWorkspaceCommand({
    draft,
    caret,
    disabled: false,
    recalledFromHistory: false,
    autocomplete: { mode: 'none' },
    isPickedSkill: () => false,
    completeItem: () => {},
    editor: { textareaRef: inputRef, setDraft, setCaret, setActiveSuggestion }
  })

  return (
    <div className="native-chat-appearance flex min-h-80 flex-col justify-end p-4">
      <div className="relative">
        <NativeChatWorkspacePickerMenu
          workspacePicker={workspace.picker}
          listboxId="fixture-workspace-picker"
        />
        <div className="rounded-xl border border-chat-composer-border bg-chat-composer-surface p-1.5 shadow-xs">
          <NativeChatPromptEditor
            inputRef={inputRef}
            initialValue={draft}
            disabled={false}
            placeholder="Ask anything, @ or /"
            onChange={(node) => {
              setDraft(node.value)
              setCaret(node.selectionStart ?? node.value.length)
            }}
            onSelect={(node) => setCaret(node.selectionStart ?? node.value.length)}
            className="min-h-12 w-full bg-transparent px-2 py-1 text-sm text-foreground outline-none"
          />
        </div>
      </div>
    </div>
  )
}

export const repoPicker = defineFixture({
  width: 520,
  render: () => <PickerHarness initialDraft="/repo " />
})

export const scopedWorktreePicker = defineFixture({
  width: 520,
  render: () => <PickerHarness initialDraft={`${repoMentionToken(REPOS[0])} /worktree `} />
})

export const allWorktreesPicker = defineFixture({
  width: 520,
  render: () => <PickerHarness initialDraft="/worktree " />
})

export const folderRepoEmpty = defineFixture({
  width: 520,
  render: () => <PickerHarness initialDraft={`${repoMentionToken(REPOS[2])} /worktree `} />
})
