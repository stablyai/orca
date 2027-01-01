import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import {
  canSwitchCreationToChat,
  findPendingLinkedWorkItemCreationId,
  needsSetupDecision,
  pendingCreationChatDraftScopeKey,
  type PendingWorktreeCreation,
  type WorktreeCreationPhase,
  type WorktreeCreationRequest
} from '@/lib/workspace/creation/pending-worktree-creation'
import { updateNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { promptTextContent } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
import {
  isInstantFolderWorktreeCreation,
  showWorktreeCreationError
} from '@/lib/workspace/creation/worktree-creation-surface'
import type * as WorktreeCreationExecuteModule from '@/lib/workspace/creation/worktree-creation-flow-execute'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import {
  getInitialWorktreeCreationPhase,
  getWorktreeCreationIndeterminate
} from '@/lib/workspace/creation/worktree-creation-flow-startup'
import { formatWorkspaceCreateError } from '@/lib/workspace/creation/workspace-create-error-format'

type CreationSurfaceOptions = {
  /** False once the user is elsewhere: the create goes on in the sidebar. */
  revealCreationSurface?: boolean
}

let creationExecute: typeof WorktreeCreationExecuteModule | null = null

// A failed load surfaces on the pending row, whose Retry loads again; never reload mid-create.
function loadWorktreeCreationExecute(): Promise<typeof WorktreeCreationExecuteModule> {
  return loadChunkWithRetry(
    () => import('@/lib/workspace/creation/worktree-creation-flow-execute'),
    {
      reloadKey: 'worktree-creation-execute',
      canRecover: () => false
    }
  ).then((module) => (creationExecute = module))
}

/** Warm the create pipeline while a creation surface is open so Create starts synchronously. */
export function preloadWorktreeCreationExecute(): void {
  if (!creationExecute) {
    void loadWorktreeCreationExecute().catch(() => undefined)
  }
}

// Contain fire-and-forget rejections or pending creation UI remains stuck without errors.
function startWorktreeCreation(
  creationId: string,
  request: WorktreeCreationRequest,
  { revealCreationSurface = true }: CreationSurfaceOptions = {}
): void {
  // Not the view the user went to meanwhile: only the creation's own screen counts as still being on it.
  const originView = revealCreationSurface ? useAppStore.getState().activeView : 'terminal'
  const execution = creationExecute
    ? creationExecute.executeWorktreeCreation(creationId, request, originView)
    : loadWorktreeCreationExecute().then((module) =>
        module.executeWorktreeCreation(creationId, request, originView)
      )
  execution.catch((error: unknown) => {
    console.error('worktree create: unhandled failure', creationId, error)
    const store = useAppStore.getState()
    if (!store.pendingWorktreeCreations[creationId]) {
      return
    }
    showWorktreeCreationError(store, creationId, originView, formatWorkspaceCreateError(error))
  })
}

// The chat composer shows before the worktree exists, so a linked item's draft starts there.
function seedPendingChatDraft(
  creationId: string,
  request: WorktreeCreationRequest,
  prior?: WorktreeCreationRequest
): void {
  const draft = request.launchDraftPrompt
  if (
    !draft ||
    draft === prior?.launchDraftPrompt ||
    request.promptDelivery !== 'draft' ||
    request.agentLaunchRoute !== 'structured-native-chat'
  ) {
    return
  }
  updateNativeChatComposerDraft(
    pendingCreationChatDraftScopeKey(creationId),
    { text: draft, document: promptTextContent(draft) },
    'immediate'
  )
}

export function switchCreationToChat(creationId: string): void {
  const entry = useAppStore.getState().pendingWorktreeCreations[creationId]
  if (!entry || !canSwitchCreationToChat(entry)) {
    return
  }
  const request: WorktreeCreationRequest = {
    ...entry.request,
    agentLaunchRoute: 'structured-native-chat',
    requestedSurface: undefined,
    canSwitchToChat: false,
    startup: undefined,
    suppressTerminalFocusOnCompletion: false
  }
  seedPendingChatDraft(creationId, request)
  appStoreActions.updatePendingWorktreeCreation(creationId, { request })
}

/** The prompt is the pending chat's first message, so its images are held with it. */
function heldPromptImages({
  promptImages
}: WorktreeCreationRequest): Pick<PendingWorktreeCreation, 'heldChatAttachments'> {
  return promptImages?.length ? { heldChatAttachments: promptImages } : {}
}

function addPendingCreation(
  creationId: string,
  request: WorktreeCreationRequest,
  phase: WorktreeCreationPhase,
  { revealCreationSurface = true }: CreationSurfaceOptions
): void {
  const store = useAppStore.getState()
  const indeterminate = getWorktreeCreationIndeterminate(request)
  const loaderVisible = !(
    isInstantFolderWorktreeCreation(store, request) &&
    phase !== 'preparing' &&
    phase !== 'provisioning-vm'
  )
  store.beginPendingWorktreeCreation(
    {
      creationId,
      phase,
      status: 'creating',
      startedAt: Date.now(),
      indeterminate,
      loaderVisible,
      ...heldPromptImages(request),
      request
    },
    { select: revealCreationSurface }
  )
  seedPendingChatDraft(creationId, request)
  if (!revealCreationSurface) {
    return
  }
  // Creation UI renders only in terminal view; activate it before publishing the panel.
  if (loaderVisible) {
    store.setActiveView('terminal')
  }
  store.setSidebarOpen(true)
}

/** Start creation without blocking the composer; the pending panel owns preparation and errors. */
export function runBackgroundWorktreeCreation(
  request: WorktreeCreationRequest,
  options: CreationSurfaceOptions = {}
): string {
  const store = useAppStore.getState()
  const existingCreationId = findPendingLinkedWorkItemCreationId(
    store.pendingWorktreeCreations,
    request
  )
  if (existingCreationId) {
    if (options.revealCreationSurface !== false) {
      store.updatePendingWorktreeCreation(existingCreationId, { loaderVisible: true })
      store.setActivePendingWorktreeCreation(existingCreationId)
      store.setActiveView('terminal')
      store.setSidebarOpen(true)
    }
    return existingCreationId
  }
  // Plain-HTTP LAN clients lack randomUUID; createBrowserUuid uses getRandomValues fallback.
  const creationId = createBrowserUuid()
  addPendingCreation(creationId, request, getInitialWorktreeCreationPhase(request), options)
  startWorktreeCreation(creationId, request, options)
  return creationId
}

/** Stage a pending entry before async preflight so the UI shows immediate progress. */
export function beginBackgroundWorktreePreparation(
  request: WorktreeCreationRequest,
  options: CreationSurfaceOptions = {}
): string {
  const creationId = createBrowserUuid()
  addPendingCreation(creationId, request, 'preparing', options)
  return creationId
}

/** Continue a staged pending entry once async preflight has produced a final request. */
export function continueBackgroundWorktreeCreation(
  creationId: string,
  request: WorktreeCreationRequest,
  options: CreationSurfaceOptions = {}
): boolean {
  const store = useAppStore.getState()
  const staged = store.pendingWorktreeCreations[creationId]
  if (!staged) {
    return false
  }
  seedPendingChatDraft(creationId, request, staged.request)
  // Remote creates emit no phases; use captured submit-owner progress mode so Retry cannot change with focused runtime.
  store.updatePendingWorktreeCreation(creationId, {
    phase: getInitialWorktreeCreationPhase(request),
    status: 'creating',
    startedAt: Date.now(),
    error: undefined,
    errorHelp: undefined,
    provisioningLog: undefined,
    checkoutProgress: undefined,
    ...heldPromptImages(request),
    request
  })
  // Late background preflight preserves pending rows without reselecting creation after navigation.
  if (options.revealCreationSurface !== false) {
    store.setActivePendingWorktreeCreation(creationId)
    store.setActiveView('terminal')
    store.setSidebarOpen(true)
  }
  startWorktreeCreation(creationId, request, options)
  return true
}

/** Answer Skip on a create the host refused for a missing Run/Skip. Run needs the form's trust prompt. */
export function retryWithoutSetup(creationId: string): void {
  const entry = useAppStore.getState().pendingWorktreeCreations[creationId]
  if (!entry || !needsSetupDecision(entry)) {
    return
  }
  const {
    approvedSetupHash: _hash,
    approvedSetupHashes: _hashes,
    setupNotChecked: _mark,
    ...request
  } = entry.request
  appStoreActions.updatePendingWorktreeCreation(creationId, {
    request: { ...request, setupDecision: 'skip' }
  })
  retryBackgroundWorktreeCreation(creationId)
}

/** Re-run a failed creation from its panel, reusing the captured request. */
export function retryBackgroundWorktreeCreation(creationId: string): void {
  const store = useAppStore.getState()
  const entry = store.pendingWorktreeCreations[creationId]
  if (!entry) {
    return
  }
  if (entry.chatInputHandedOff && entry.worktreeId) {
    store.updatePendingWorktreeCreation(creationId, {
      status: 'creating',
      error: undefined,
      errorHelp: undefined
    })
    store.setActivePendingWorktreeCreation(creationId)
    store.setActiveView('terminal')
    void retryCreatedWorktreeChat(creationId, entry.worktreeId, entry.request)
    return
  }
  const request = withIssueCommandRecheck(entry.request)
  store.updatePendingWorktreeCreation(creationId, {
    request,
    status: 'creating',
    loaderVisible: true,
    startedAt: Date.now(),
    phase: getInitialWorktreeCreationPhase(request),
    error: undefined,
    errorHelp: undefined,
    provisioningLog: undefined,
    environmentCheck: undefined,
    checkoutProgress: undefined,
    worktreeId: undefined,
    workspaceCreated: undefined,
    chatHandedOffAt: undefined
  })
  store.setActivePendingWorktreeCreation(creationId)
  store.setActiveView('terminal')
  store.setSidebarOpen(true)
  startWorktreeCreation(creationId, request)
}

/** The command's text or its trust may have changed since it was prepared. */
function withIssueCommandRecheck(request: WorktreeCreationRequest): WorktreeCreationRequest {
  return request.issueCommandSource
    ? {
        ...request,
        issueCommand: undefined,
        hookPreparation: {
          executionHostId: request.executionHostId,
          keepsSetupAnswer: true,
          issueCommand: request.issueCommandSource
        }
      }
    : request
}

async function retryCreatedWorktreeChat(
  creationId: string,
  worktreeId: string,
  request: WorktreeCreationRequest
): Promise<void> {
  const { launchStructuredWorktreeSession } = await import('./worktree-creation-structured-session')
  const result = await launchStructuredWorktreeSession({
    creationId,
    worktreeId,
    request,
    agentLaunchRoute: 'structured-native-chat',
    shouldActivateOnCompletion: true,
    activation: false,
    primaryTabId: null
  })
  if (result.cancelled || result.retainedInput) {
    return
  }
  const launchAgent =
    result.agent ??
    useAppStore.getState().pendingWorktreeCreations[creationId]?.chatLaunchPick?.agent ??
    request.agent
  const { completeWorktreeCreation } = await import('./worktree-creation-completion')
  await completeWorktreeCreation({
    creationId,
    worktreeId,
    request,
    structuredLaunchAccepted: true,
    activation: result.activation,
    primaryTabId: result.primaryTabId,
    backendSpawned: false,
    hostPlannedStartup: false,
    focusOnCompletion: false
  })
  if (!result.started || !request.handToBot) {
    return
  }
  const [{ findWorktreeById }, { handOverCreatedWorktreeWithToast }] = await Promise.all([
    import('@/store/github/refresh/worktree-refresh'),
    import('@/lib/workspace/creation/hand-over-created-worktree')
  ])
  const worktree = findWorktreeById(
    useAppStore.getState(),
    worktreeId,
    request.workspaceRunContext?.hostId ?? request.executionHostId
  )
  if (worktree) {
    await handOverCreatedWorktreeWithToast(worktree, request.handToBot, launchAgent)
  }
}
