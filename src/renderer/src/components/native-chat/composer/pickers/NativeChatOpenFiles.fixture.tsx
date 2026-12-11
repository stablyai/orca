import { useRef, useState } from 'react'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import {
  makeFolderWorkspace,
  makeUnifiedTab
} from '../../../worktree-jump/worktree-jump-palette-test-fixtures'
import { deriveComposerAutocomplete } from '../../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { NativeChatComposerField } from '../editor/NativeChatComposerField'
import type { NativeChatComposerInput } from '../editor/native-chat-composer-input'
import { useNativeChatPickerCompletion } from './use-native-chat-picker-completion'
import { useNativeChatComposerMentions } from '../../native-chat-composer-room'
import { NativeChatRoomContext } from '../../native-chat-room-context'
import type { NativeChatComposerRoom } from '../native-chat-composer-types'
import { useNativeChatStoreAppearanceStyle } from '../../appearance/use-native-chat-store-appearance-style'

const WORKSPACE = 'folder:planner'
const TAB = 'planner-chat'
const HOME = '/home/example/.orca/bots/planner'
const noop = () => {}
const ime = { isComposing: () => false, ownsKeyDown: () => false, reset: noop, setComposing: noop }
const BOT_ROOM: NativeChatComposerRoom = {
  withFiles: true,
  placeholder: 'Ask anything, @ or /',
  mentions: [{ name: 'Researcher', key: 'researcher', icon: null }]
}

function file(filePath: string, overrides: Partial<OpenFile> = {}): OpenFile {
  return {
    id: filePath,
    filePath,
    relativePath: filePath,
    worktreeId: WORKSPACE,
    language: 'markdown',
    isDirty: false,
    mode: 'edit',
    ...overrides
  }
}

function OpenFilesComposer({
  withBots = false,
  tabId = TAB,
  worktreeId = WORKSPACE
}: {
  withBots?: boolean
  tabId?: string
  worktreeId?: string
}): React.JSX.Element {
  const appearance = useNativeChatStoreAppearanceStyle()
  const [draft, setDraft] = useState('Ask about @')
  const [caret, setCaret] = useState(draft.length)
  const [activeSuggestion, setActiveSuggestion] = useState(0)
  const input = useRef<NativeChatComposerInput>(null)
  const disabledRef = useRef(false)
  const skillOriginRef = useRef<string | null>(null)
  const autocomplete = deriveComposerAutocomplete(draft, caret, [])
  const completion = useNativeChatPickerCompletion({
    agent: 'claude',
    terminalTabId: tabId,
    draft,
    caret,
    autocomplete,
    disabledRef,
    skillOriginRef,
    textareaRef: input,
    isComposing: ime.isComposing,
    setDraft,
    setCaret,
    setActiveSuggestion,
    clearDismissed: noop
  })
  const mentions = useNativeChatComposerMentions(
    withBots ? BOT_ROOM : undefined,
    draft,
    { autocomplete, completeMention: completion.completeMention },
    { terminalTabId: tabId, structuredWorktreeId: worktreeId, caret }
  )
  return (
    <div
      className="native-chat-appearance bg-chat-canvas px-4 pb-4"
      data-fixture-draft={draft}
      style={{ ...appearance, paddingTop: 320 }}
    >
      <NativeChatRoomContext.Provider value={mentions.roomContext}>
        <NativeChatComposerField
          draftScopeKey="fixture:open-file-mentions"
          textareaRef={input}
          draft={draft}
          disabled={false}
          hasPty
          canSend
          autocomplete={autocomplete}
          mentionFiles={mentions.mentionFiles}
          activeSuggestion={activeSuggestion}
          notices={[]}
          imageAttachments={[]}
          sendButtonDisabled={false}
          isWorking={false}
          hasDraft
          attachDisabled={false}
          dictationDisabled={false}
          isDictating={false}
          isDictationHoldMode={false}
          imeEnterGesture={ime}
          onDraftChange={(value, element) => {
            setDraft(value)
            setCaret(element.selectionStart ?? value.length)
          }}
          onTextareaSelect={(element) => setCaret(element.selectionStart ?? element.value.length)}
          onKeyDown={noop}
          onImeSettled={noop}
          onPaste={noop}
          pickerListboxId="open-file-mentions"
          onChoosePickerItem={completion.completeItem}
          onRetrySkills={noop}
          onChooseMentionFile={mentions.chooseMention}
          onHoverMentionOption={setActiveSuggestion}
          onRemoveImageAttachment={noop}
          onAttach={noop}
          onDictationToggle={noop}
          onDictationHoldStart={noop}
          onDictationHoldEnd={noop}
          onSend={noop}
          sessionOptionsSurface={null}
          sessionOptionsSnapshot={[]}
        />
      </NativeChatRoomContext.Provider>
    </div>
  )
}

const scene = (width: number, withBots = false) =>
  defineFixture({
    width,
    store: {
      activeWorktreeId: WORKSPACE,
      activeWorkspaceExecutionHostId: 'local',
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'planner',
          folderPath: HOME,
          executionHostId: 'local'
        })
      ],
      unifiedTabsByWorktree: {
        [WORKSPACE]: [
          {
            ...makeUnifiedTab(TAB, WORKSPACE, 'planner-session', 'Planner'),
            contentType: 'agent-session',
            agentSessionAgent: 'claude',
            executionHostId: 'local'
          }
        ]
      },
      structuredSessionLaunchDirectoryByTabId: {
        [TAB]: { sessionId: 'planner-session', launchDirectory: `${HOME}/work` }
      },
      openFiles: [
        file('/home/example/notes/Project brief.md', { mode: 'markdown-preview' }),
        file(`${HOME}/AGENTS.md`),
        // This same-named remote document must not be suggested to the local chat.
        file('/srv/notes/Remote plan.md', { runtimeEnvironmentId: 'example-remote' }),
        file('/home/example/notes/Deleted.md', { externalMutation: 'deleted' }),
        file('/home/example/notes/Untitled.md', { isUntitled: true })
      ]
    },
    setup: () => {
      window.api.fs.listFiles = async () => ['AGENTS.md', 'README.md', 'work/tasks.md']
    },
    render: () => <OpenFilesComposer withBots={withBots} />
  })

export const narrow = scene(320)
export const medium = scene(390)
export const wide = scene(720)
export const botChat = scene(390, true)

const FLOATING_TAB = 'retained-floating-chat'
const PINNED_FOLDER = '/home/example/previous-workspace'
const LISTING_FOLDER = '/home/example/new-workspace'
const floatingScene = (openFileRoot: string, width: number) =>
  defineFixture({
    width,
    store: {
      activeWorktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      activeWorkspaceExecutionHostId: 'local',
      floatingWorkspacePath: LISTING_FOLDER,
      unifiedTabsByWorktree: {
        [FLOATING_TERMINAL_WORKTREE_ID]: [
          {
            ...makeUnifiedTab(
              FLOATING_TAB,
              FLOATING_TERMINAL_WORKTREE_ID,
              'retained-session',
              'Retained chat'
            ),
            contentType: 'agent-session',
            agentSessionAgent: 'claude',
            executionHostId: 'local'
          }
        ]
      },
      structuredSessionLaunchDirectoryByTabId: {
        [FLOATING_TAB]: { sessionId: 'retained-session', launchDirectory: PINNED_FOLDER }
      },
      openFiles: [file(`${openFileRoot}/README.md`, { worktreeId: FLOATING_TERMINAL_WORKTREE_ID })]
    },
    setup: () => {
      window.api.fs.listFiles = async () => ['README.md', 'Readme.md', 'notes/guide.md']
    },
    render: () => (
      <OpenFilesComposer tabId={FLOATING_TAB} worktreeId={FLOATING_TERMINAL_WORKTREE_ID} />
    )
  })

export const movedFloatingDirectory = floatingScene(LISTING_FOLDER, 320)
export const differentFloatingFiles = floatingScene(PINNED_FOLDER, 390)
