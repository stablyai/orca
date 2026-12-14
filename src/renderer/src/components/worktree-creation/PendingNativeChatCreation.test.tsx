// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import type React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  pendingCreationOpensNativeChat,
  type PendingWorktreeCreation
} from '@/lib/workspace/creation/pending-worktree-creation'

type FakeAppState = { pendingWorktreeCreations: Record<string, PendingWorktreeCreation> }

const store = vi.hoisted(() => {
  const state: FakeAppState = { pendingWorktreeCreations: {} }
  return { state, listeners: new Set<() => void>() }
})

// `@/store` and `@/store/index` are one module; both specifiers get the same factory.
async function mockAppStoreModule() {
  const { useSyncExternalStore } = await import('react')
  const subscribe = (listener: () => void): (() => void) => {
    store.listeners.add(listener)
    return () => store.listeners.delete(listener)
  }
  const useAppStore = (selector: (state: typeof store.state) => unknown): unknown =>
    useSyncExternalStore(subscribe, () => selector(store.state))
  useAppStore.getState = () => store.state
  return { useAppStore }
}
vi.mock('@/store/index', () => mockAppStoreModule())
vi.mock('@/store', () => mockAppStoreModule())
vi.mock('@/lib/workspace/ownership/visible-account-surface', () => ({
  pendingChatAccountOwner: () => ({ sourceWorktreeId: undefined, hostId: null })
}))
vi.mock('./use-pending-native-chat-options', () => ({
  usePendingNativeChatOptions: () => ({ surface: undefined, snapshot: undefined })
}))
vi.mock('@/components/native-chat/appearance/use-native-chat-store-appearance-style', () => ({
  useNativeChatStoreAppearanceStyle: () => ({})
}))
const composerDrop = vi.hoisted(() => ({
  deliver: vi.fn(async (_paths: string[]) => {}),
  disabled: false
}))
// The real composer publishes this claim; the pane around it must route OS file drops to it.
vi.mock('@/components/native-chat/composer/NativeChatComposer', async () => {
  const { useNativeChatPaneFileDropClaim } =
    await import('@/components/native-chat/attachments/intake/NativeChatPaneFileDropSurface')
  function ClaimingComposer(props: {
    canSend?: boolean
    unavailableHint?: string
  }): React.JSX.Element {
    const disabled =
      composerDrop.disabled || props.canSend === false || props.unavailableHint !== undefined
    useNativeChatPaneFileDropClaim({
      destinationKey: 'pending-composer',
      focusScopeKey: 'pending-composer',
      disabled,
      captureExternalDrop: () => composerDrop.deliver,
      onDragOverCapture: () => {},
      onDropCapture: () => {}
    })
    return (
      <div
        data-testid="pending-composer"
        data-disabled={disabled ? 'true' : 'false'}
        data-unavailable-hint={props.unavailableHint ?? ''}
      />
    )
  }
  return { NativeChatComposer: ClaimingComposer }
})
vi.mock('./PendingCreationQueuedMessages', () => ({
  PendingCreationQueuedMessages: () => null
}))
vi.mock('@/lib/workspace/creation/worktree-creation-flow', () => ({
  retryBackgroundWorktreeCreation: vi.fn()
}))

import PendingNativeChatCreation from './PendingNativeChatCreation'

const CREATION_ID = 'creation-1'
const T0 = 1_800_000_000_000

type EntryPatch = Partial<Omit<PendingWorktreeCreation, 'request'>> & {
  agent?: TuiAgent | null
  request?: Partial<PendingWorktreeCreation['request']>
}

function setEntry(patch: EntryPatch): PendingWorktreeCreation {
  const { agent = 'antigravity', request, ...rest } = patch
  const entry: PendingWorktreeCreation = {
    creationId: CREATION_ID,
    phase: 'creating',
    status: 'creating',
    startedAt: T0,
    indeterminate: false,
    loaderVisible: true,
    request: {
      repoId: 'repo-1',
      name: 'ui-fixes',
      setupDecision: 'inherit',
      agent,
      agentLaunchRoute: 'structured-native-chat',
      pendingFirstAgentMessageRename: false,
      note: '',
      startupPlan: null,
      quickPrompt: '',
      quickTelemetry: null,
      ...request
    },
    ...rest
  }
  store.state = { pendingWorktreeCreations: { [CREATION_ID]: entry } }
  for (const listener of store.listeners) {
    listener()
  }
  return entry
}

class FakeResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  // The empty state's scroll fades observe their size; layout is irrelevant here.
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  store.state = { pendingWorktreeCreations: {} }
})

// Every agent that can open in Chat mode shares this pending surface: the built-in SDK agents and the ACP ones.
const CHAT_AGENTS: readonly TuiAgent[] = [
  'antigravity',
  'dsh',
  'claude',
  'codex',
  'opencode',
  'copilot',
  'cursor',
  'grok',
  'kiro',
  'goose',
  'cline',
  'droid',
  'devin',
  'kimi',
  'qwen-code',
  'hermes',
  'omp',
  'codebuddy',
  'aug'
]

describe('PendingNativeChatCreation workspace loader', () => {
  it.each(CHAT_AGENTS)('shows the workspace loader for %s before the first message', (agent) => {
    expect(pendingCreationOpensNativeChat(setEntry({ agent }))).toBe(true)
    render(<PendingNativeChatCreation creationId={CREATION_ID} />)
    expect(screen.getByRole('status').textContent).toBe('Creating worktree…')
    // The composer stays usable while the worktree is created.
    expect(screen.getByTestId('pending-composer')).toBeTruthy()
  })

  it('follows each creation phase, including checkout progress and runtime hosts', () => {
    setEntry({ phase: 'preparing' })
    render(<PendingNativeChatCreation creationId={CREATION_ID} />)
    expect(screen.getByRole('status').textContent).toBe('Preparing workspace…')

    act(() => setEntry({ phase: 'fetching' }))
    expect(screen.getByRole('status').textContent).toBe('Fetching base branch…')

    act(() =>
      setEntry({
        phase: 'creating',
        checkoutProgress: { percent: 42, completed: 420, total: 1_000 }
      })
    )
    expect(screen.getByRole('status').textContent).toBe('Checking out files… 42%')
    expect(screen.getByRole('progressbar')).toBeTruthy()

    act(() => setEntry({ indeterminate: true }))
    expect(screen.getByRole('status').textContent).toBe('Setting up your workspace…')
  })

  it('says the chat is opening once the worktree is ready and the launch owns the input', () => {
    setEntry({ chatInputHandedOff: true, chatHandedOffAt: T0 })
    render(<PendingNativeChatCreation creationId={CREATION_ID} />)
    expect(screen.getByRole('status').textContent).toBe('Opening chat…')
  })

  it('hands progress to the steps card once a message is held', () => {
    setEntry({ heldChatMessage: 'fix the sidebar' })
    render(<PendingNativeChatCreation creationId={CREATION_ID} />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByText('Create worktree')).toBeTruthy()
  })

  it('treats an auto-submit composer prompt as held, so only the steps card shows progress', () => {
    setEntry({ request: { quickPrompt: 'ship it', promptDelivery: 'auto-submit' } })
    render(<PendingNativeChatCreation creationId={CREATION_ID} />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByText('Create worktree')).toBeTruthy()
  })

  it('shows the failure with Retry instead of a spinner when creation fails', () => {
    setEntry({ status: 'error', error: 'git worktree add failed' })
    render(<PendingNativeChatCreation creationId={CREATION_ID} />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByText('git worktree add failed')).toBeTruthy()
    expect(screen.getByRole('button', { name: /retry/i })).toBeTruthy()
  })
})

type OsFileDrag = { event: Event; dataTransfer: { dropEffect: string } }

function osFileDragEvent(type: 'dragenter' | 'dragover' | 'drop', file: File): Event {
  return osFileDrag(type, file).event
}

function osFileDrag(type: 'dragenter' | 'dragover' | 'drop', file: File): OsFileDrag {
  const event = new Event(type, { bubbles: true, cancelable: true })
  const dataTransfer = { types: ['Files'], files: [file], dropEffect: 'none', effectAllowed: 'all' }
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
  // Only a real OS gesture is trusted; the drop owner ignores synthetic drops.
  Object.defineProperty(event, 'isTrusted', { value: true })
  return { event, dataTransfer }
}

describe('PendingNativeChatCreation file drops', () => {
  beforeEach(() => {
    composerDrop.deliver.mockClear()
    composerDrop.disabled = false
  })

  it('takes an image dropped while the worktree is still being created', async () => {
    const prepareDroppedPaths = vi.fn(async ({ paths }: { paths: string[] }) => ({
      paths,
      failures: []
    }))
    vi.stubGlobal('api', {
      fs: { getPathForFile: () => '/Users/me/Desktop/shot.png', prepareDroppedPaths }
    })
    setEntry({ status: 'creating', phase: 'creating' })
    render(<PendingNativeChatCreation creationId={CREATION_ID} />)
    const composer = screen.getByTestId('pending-composer')
    const image = new File(['png'], 'shot.png', { type: 'image/png' })

    act(() => {
      composer.dispatchEvent(osFileDragEvent('dragenter', image))
    })
    const dragOver = osFileDrag('dragover', image)
    act(() => {
      composer.dispatchEvent(dragOver.event)
    })
    // Without a pane drop owner the app-wide guard refuses the drag, so nothing invites the drop.
    expect(dragOver.event.defaultPrevented).toBe(true)
    expect(dragOver.dataTransfer.dropEffect).toBe('copy')
    expect(document.querySelector('[data-native-chat-drop-overlay]')).not.toBeNull()

    act(() => {
      composer.dispatchEvent(osFileDragEvent('drop', image))
    })
    await waitFor(() =>
      expect(composerDrop.deliver).toHaveBeenCalledWith(['/Users/me/Desktop/shot.png'])
    )
    expect(document.querySelector('[data-native-chat-drop-overlay]')).toBeNull()
  })

  it('hands a drop prepared after the pending pane closed to the composer that took it', async () => {
    const preparation = Promise.withResolvers<{ paths: string[]; failures: [] }>()
    vi.stubGlobal('api', {
      fs: {
        getPathForFile: () => '/Users/me/Desktop/shot.png',
        prepareDroppedPaths: () => preparation.promise
      }
    })
    setEntry({ status: 'creating', phase: 'creating' })
    const { unmount } = render(<PendingNativeChatCreation creationId={CREATION_ID} />)
    const composer = screen.getByTestId('pending-composer')
    const image = new File(['png'], 'shot.png', { type: 'image/png' })
    act(() => {
      composer.dispatchEvent(osFileDragEvent('dragover', image))
      composer.dispatchEvent(osFileDragEvent('drop', image))
    })
    // The worktree finishes while main still prepares the file, and the started chat replaces this pane.
    unmount()
    preparation.resolve({ paths: ['/Users/me/Desktop/shot.png'], failures: [] })
    // The composer's captured destination settles the file or reports it; the pane must not drop it silently.
    await waitFor(() =>
      expect(composerDrop.deliver).toHaveBeenCalledWith(['/Users/me/Desktop/shot.png'])
    )
  })

  it('refuses a drag while the composer is guarded', () => {
    composerDrop.disabled = true
    setEntry({ status: 'creating', phase: 'creating' })
    render(<PendingNativeChatCreation creationId={CREATION_ID} />)
    const composer = screen.getByTestId('pending-composer')
    const image = new File(['png'], 'shot.png', { type: 'image/png' })
    const dragOver = osFileDrag('dragover', image)
    act(() => {
      composer.dispatchEvent(osFileDragEvent('dragenter', image))
      composer.dispatchEvent(dragOver.event)
    })
    expect(dragOver.dataTransfer.dropEffect).toBe('none')
    expect(document.querySelector('[data-native-chat-drop-overlay]')).toBeNull()
    act(() => {
      composer.dispatchEvent(osFileDragEvent('drop', image))
    })
    expect(composerDrop.deliver).not.toHaveBeenCalled()
  })

  it('locks the composer read-only and refuses drops during cross-window handoff while keeping same-window handoff writable', async () => {
    const prepareDroppedPaths = vi.fn(async ({ paths }: { paths: string[] }) => ({
      paths,
      failures: []
    }))
    vi.stubGlobal('api', {
      fs: { getPathForFile: () => '/Users/me/Desktop/shot.png', prepareDroppedPaths }
    })
    setEntry({
      status: 'creating',
      phase: 'creating',
      chatInputHandedOff: true,
      chatHandedOffAt: T0
    })
    render(<PendingNativeChatCreation creationId={CREATION_ID} />)
    const composer = screen.getByTestId('pending-composer')
    const image = new File(['png'], 'shot.png', { type: 'image/png' })

    // Same-window handoff keeps the editor and drops writable until the local tab mounts.
    expect(composer.dataset.disabled).toBe('false')
    const sameWindowDragOver = osFileDrag('dragover', image)
    act(() => {
      composer.dispatchEvent(osFileDragEvent('dragenter', image))
      composer.dispatchEvent(sameWindowDragOver.event)
    })
    expect(sameWindowDragOver.dataTransfer.dropEffect).toBe('copy')

    // Cross-window handoff marks the pending composer read-only and rejects drops.
    act(() =>
      setEntry({
        status: 'creating',
        phase: 'creating',
        chatInputHandedOff: true,
        chatInputReadOnly: true,
        chatHandedOffAt: T0
      })
    )
    expect(composer.dataset.disabled).toBe('true')
    expect(composer.dataset.unavailableHint).toBe('Opening chat…')
    const crossWindowDragOver = osFileDrag('dragover', image)
    act(() => {
      composer.dispatchEvent(osFileDragEvent('dragenter', image))
      composer.dispatchEvent(crossWindowDragOver.event)
    })
    expect(crossWindowDragOver.dataTransfer.dropEffect).toBe('none')
    expect(document.querySelector('[data-native-chat-drop-overlay]')).toBeNull()
    act(() => {
      composer.dispatchEvent(osFileDragEvent('drop', image))
    })
    expect(composerDrop.deliver).not.toHaveBeenCalled()
  })
})
