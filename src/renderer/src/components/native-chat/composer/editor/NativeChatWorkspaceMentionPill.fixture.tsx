import { useRef } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatMentionNamesContext } from '../../native-chat-markdown-mentions'
import {
  NativeChatWorkspaceMentionTargetContext,
  type NativeChatWorkspaceMentionTarget
} from '../../native-chat-room-context'
import {
  folderWorkspaceMentionToken,
  newWorktreeMentionToken,
  repoMentionToken,
  worktreeMentionToken,
  type WorkspaceMention
} from '../../../../../../shared/bots/bot-workspace-mention-context'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { NativeChatPromptEditor } from './NativeChatPromptEditor'

const REPO = { id: 'repo-app', displayName: 'my-app' }
const FOLDER_REPO = { id: 'repo-notes', displayName: 'design-docs' }
const WORKTREE = {
  id: 'repo-app::/Users/dev/my-app/.worktrees/feat-auth',
  label: 'feat/auth-refactor'
}
const FOLDER = { id: 'folder-notes', name: 'Product Notes' }

const TARGETS = new Map<string, NativeChatWorkspaceMentionTarget>([
  [`repo:${REPO.id}`, { label: REPO.displayName, path: '/Users/dev/my-app', isFolder: false }],
  [
    `repo:${FOLDER_REPO.id}`,
    { label: FOLDER_REPO.displayName, path: '/Users/dev/design-docs', isFolder: true }
  ],
  [
    `worktree:${WORKTREE.id}`,
    {
      label: 'my-app',
      detail: 'feat/auth-refactor',
      path: '/Users/dev/my-app/.worktrees/feat-auth'
    }
  ],
  [`folder:${FOLDER.id}`, { label: 'Product Notes', path: '/Users/dev/notes', isFolder: true }],
  [`new-worktree:${REPO.id}`, { label: 'my-app', path: '/Users/dev/my-app' }],
  [`new-worktree:`, {}]
])

const lookup = (
  kind: WorkspaceMention['kind'],
  id: string
): NativeChatWorkspaceMentionTarget | undefined => {
  if (id === 'missing-repo' || id === 'missing-wt') {
    return { missing: true }
  }
  return TARGETS.get(`${kind}:${id}`)
}

const DRAFT = `Fix token refresh in ${repoMentionToken(REPO)} ${worktreeMentionToken(WORKTREE)} and check ${folderWorkspaceMentionToken(FOLDER)}`

function Composer({ value }: { value: string }): React.JSX.Element {
  const inputRef = useRef<NativeChatComposerInput>(null)
  return (
    <NativeChatWorkspaceMentionTargetContext.Provider value={lookup}>
      <div className="native-chat-appearance p-4">
        <div className="rounded-xl border border-chat-composer-border bg-chat-composer-surface p-1.5 shadow-xs">
          <NativeChatPromptEditor
            inputRef={inputRef}
            initialValue={value}
            disabled={false}
            placeholder="Ask anything, @ or /"
            onChange={() => {}}
            onSelect={() => {}}
            className="min-h-14 w-full bg-transparent px-2 py-1 text-sm text-foreground outline-none"
          />
        </div>
      </div>
    </NativeChatWorkspaceMentionTargetContext.Provider>
  )
}

export const picked = defineFixture({
  width: 640,
  render: () => <Composer value={DRAFT} />
})

export const states = defineFixture({
  width: 640,
  render: () => (
    <Composer
      value={`${repoMentionToken(FOLDER_REPO)} ${newWorktreeMentionToken(REPO)} ${newWorktreeMentionToken()} ${repoMentionToken({ id: 'missing-repo', displayName: 'deleted-repo' })}`}
    />
  )
})

export const narrow = defineFixture({
  width: 320,
  render: () => <Composer value={DRAFT} />
})

export const sent = defineFixture({
  width: 640,
  render: () => (
    <NativeChatMentionNamesContext.Provider value={null}>
      <div className="native-chat-appearance p-4">
        <NativeChatMarkdown
          content={`${DRAFT} or ${newWorktreeMentionToken(REPO)}`}
          variant="document"
        />
      </div>
    </NativeChatMentionNamesContext.Provider>
  )
})
