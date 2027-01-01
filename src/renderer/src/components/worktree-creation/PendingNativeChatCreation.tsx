import { outcomeUnknownText } from '@/runtime/errors/ipc-error'
import React from 'react'
import { Loader2 } from 'lucide-react'
import { useAppStore } from '@/store/index'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { LOCAL_STAGED_IMAGE_CONTEXT } from '@/components/native-chat/media/images/transcript-image-source'
import { getRuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import {
  normalizeSyntaxColorScheme,
  SyntaxColorSchemeContext
} from '@/lib/syntax-highlighting/syntax-color-scheme'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  retryBackgroundWorktreeCreation,
  retryWithoutSetup
} from '@/lib/workspace/creation/worktree-creation-flow'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { holdNativeChatStagedInput } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import {
  getCreationProgressLabel,
  needsSetupDecision,
  pendingCreationChatAgent,
  pendingCreationChatDraftScopeKey,
  pendingCreationHeldChatMessage,
  pendingCreationTitle,
  type PendingWorktreeCreation
} from '@/lib/workspace/creation/pending-worktree-creation'
import { shouldPreserveEditableFocus } from '@/lib/text-input/focus/editable-focus-preservation'
import { NativeChatComposer } from '@/components/native-chat/composer/NativeChatComposer'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import type { NativeChatStructuredComposerTransport } from '@/components/native-chat/composer/submit/native-chat-structured-composer-transport'
import { useNativeChatComposerError } from '@/components/native-chat/composer/controls/use-native-chat-composer-notice'
import type { NativeChatComposerNotice } from '@/components/native-chat/composer/controls/native-chat-composer-notice'
import { NativeChatEmptyState } from '@/components/native-chat/host-access/NativeChatEmptyState'
import { NativeChatPaneFileDropSurface } from '@/components/native-chat/attachments/intake/NativeChatPaneFileDropSurface'
import { NativeChatUserMessageRow } from '@/components/native-chat/messages/rows/NativeChatUserMessageRow'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  NATIVE_CHAT_TRANSCRIPT_COLUMN_CLASS,
  nativeChatTranscriptOuterClass
} from '@/components/native-chat/appearance/native-chat-appearance-style'
import { useNativeChatOwnMessageSide } from '@/components/native-chat/appearance/use-native-chat-own-message-side'
import { useNativeChatStoreAppearanceStyle } from '@/components/native-chat/appearance/use-native-chat-store-appearance-style'
import { agentSessionInteractionCommand } from '#shared/agent-session/options/permissions/agent-session-interaction-mode'
import { deriveNativeChatRowContent } from '#shared/native-chat/transcript/row-content/native-chat-row-content'
import WorktreeCreationTabStrip from './WorktreeCreationTabStrip'
import { PendingCreationQueuedMessages } from './PendingCreationQueuedMessages'
import { PendingCreationStatusLine } from './PendingCreationStatusLine'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { WorktreeSetupSteps } from './WorktreeSetupSteps'
import { useFailedSetupRepair } from '../runtime-access/rejected-host-repair'
import { deriveWorktreeSetupSteps } from './worktree-setup-steps'
import { formatElapsedTime, useWorktreeCreationClock } from './worktree-creation-clock'
import { pendingChatAccountOwner } from '@/lib/workspace/ownership/visible-account-surface'
import type { NativeChatComposerDraftImage } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { usePendingNativeChatOptions } from './use-pending-native-chat-options'
import { PaneCard } from '@/components/tab-group/panel/PaneCard'
import { pendingNativeChatHeldMessage } from './pending-native-chat-held-message'

const NO_COMMAND_CAUSES = {
  working: false,
  prompt: false,
  background: false,
  sending: false,
  retry: false
} as const

function failureText(entry: PendingWorktreeCreation, t: Translate = translate): string {
  return (
    entry.error ??
    t(
      'auto.components.worktree.creation.WorktreeCreationPanel.767951265d',
      'Something went wrong while creating the worktree.'
    )
  )
}

/** A native chat's own pane while its worktree is created: the composer takes the first message now and the launch sends it. */
export default function PendingNativeChatCreation({
  creationId,
  reserveCollapsedSidebarHeaderSpace = false
}: {
  creationId: string
  reserveCollapsedSidebarHeaderSpace?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const entry = useAppStoreEntry('pendingWorktreeCreations', creationId)
  const sourceWorktreeId = useAppStore(
    (s) => pendingChatAccountOwner(s, creationId).sourceWorktreeId
  )
  const executionHostId = useAppStore(
    (s) => pendingChatAccountOwner(s, creationId).hostId ?? undefined
  )
  const options = usePendingNativeChatOptions(entry, executionHostId, sourceWorktreeId)
  const appearanceStyle = useNativeChatStoreAppearanceStyle()
  const ownMessageSide = useNativeChatOwnMessageSide()
  const composerRef = React.useRef<NativeChatComposerHandle>(null)
  const { composerError, reportComposerError } = useNativeChatComposerError(NO_COMMAND_CAUSES)
  const status = entry?.status
  const outcomeUnknown = entry?.outcomeUnknown === true
  const handedOff = entry?.chatInputHandedOff === true
  const heldMessage = entry ? pendingCreationHeldChatMessage(entry) : null
  const held = heldMessage !== null
  // After a send the steps card owns progress; before it, the empty state's loader line does.
  const now = useWorktreeCreationClock(status === 'creating' && held)
  // Retry restarts the elapsed time; its steps card must not hide again.
  const [retriedId, setRetriedId] = React.useState<string | null>(null)
  const suppressFocus = entry?.request.suppressTerminalFocusOnCompletion === true
  const repair = useFailedSetupRepair(
    creationId,
    entry?.request.workspaceRunContext?.hostId ?? entry?.request.executionHostId,
    status === 'error',
    t
  )

  const agent = pendingCreationChatAgent(entry)
  const transport = React.useMemo((): NativeChatStructuredComposerTransport => {
    const sendBlockedReason =
      handedOff && status !== 'error'
        ? t(
            'auto.components.worktree.creation.PendingNativeChatCreation.openingChat',
            'Opening chat…'
          )
        : status === 'error'
          ? outcomeUnknown
            ? outcomeUnknownText(t)
            : t(
                'auto.components.worktree.creation.PendingNativeChatCreation.sendBlockedFailed',
                'Retry creating the worktree to send'
              )
          : undefined
    return {
      capturePresentation: () => () => true,
      // The launch carries the mode; other commands go to the agent as the first message.
      dispatchCommand: async (text) => {
        const mode = agentSessionInteractionCommand(agent ?? '', text)
        if (mode === null || !options.snapshot.some((option) => option.id === 'interactionMode')) {
          return { handled: false, accepted: false, error: null }
        }
        const accepted = options.surface.admits?.('interactionMode', mode) === true
        if (accepted) {
          await options.surface.setOption('interactionMode', mode)
        }
        return { handled: true, accepted, error: accepted ? null : (sendBlockedReason ?? null) }
      },
      send: (text, attachments, request) => {
        const store = useAppStore.getState()
        const current = store.pendingWorktreeCreations[creationId]
        if (!current || current.status !== 'creating' || current.chatInputHandedOff) {
          return false
        }
        const images = attachments.map(({ id, path, connectionId }) => ({
          id,
          path,
          ...(connectionId ? { connectionId } : {})
        }))
        const scope = pendingCreationChatDraftScopeKey(creationId)
        // The first message opens the chat; later ones wait here and join its first turn once it opens.
        if (pendingCreationHeldChatMessage(current) !== null) {
          holdNativeChatStagedInput(scope, { text, attachments }, { keepEarlier: true })
          store.updatePendingWorktreeCreation(creationId, {
            queuedChatMessages: [
              ...(current.queuedChatMessages ?? []),
              {
                id: createNonSecureContextUuid(),
                text,
                ...(images.length ? { attachments: images } : {}),
                ...(request?.skills?.length ? { skills: request.skills } : {})
              }
            ]
          })
          return 'queued'
        }
        holdNativeChatStagedInput(scope, { text, attachments })
        store.updatePendingWorktreeCreation(creationId, {
          heldChatMessage: text,
          heldChatAttachments: images,
          heldChatSkills: request?.skills
        })
        return true
      },
      ...(sendBlockedReason ? { sendBlockedReason } : {}),
      optionsSurface: options.surface,
      optionSnapshot: options.snapshot,
      harnessSwitch: options.harnessSwitch,
      pendingCreationId: creationId,
      worktreeId: sourceWorktreeId,
      attachmentStagingScope: pendingCreationChatDraftScopeKey(creationId),
      onError: reportComposerError,
      runtime: 'local',
      sessionId: pendingCreationChatDraftScopeKey(creationId),
      runtimeEnvironmentId: null
    }
  }, [
    agent,
    creationId,
    handedOff,
    options.harnessSwitch,
    options.snapshot,
    options.surface,
    outcomeUnknown,
    reportComposerError,
    sourceWorktreeId,
    status,
    t
  ])

  const notices = React.useMemo(
    (): NativeChatComposerNotice[] =>
      composerError ? [{ key: 'composer-error', kind: 'error', ...composerError }] : [],
    [composerError]
  )

  // Runs once per creation (suppressFocus is fixed at submit); a field elsewhere keeps its focus.
  React.useEffect(() => {
    if (suppressFocus) {
      return
    }
    const frame = requestAnimationFrame(() => {
      if (!shouldPreserveEditableFocus(document.activeElement)) {
        composerRef.current?.focus()
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [suppressFocus])

  if (!entry || agent === null) {
    return null
  }
  const agentLabel = structuredAgentLabel(agent)
  const isError = entry.status === 'error'
  const tabId = `${pendingCreationChatDraftScopeKey(creationId)}:tab`
  // Explicit back-outs drop the unsent draft; completion leaves it for the launch to move.
  const dismiss = (): void => {
    useAppStore.getState().removePendingWorktreeCreation(creationId)
  }
  const elapsedMs = now - entry.startedAt
  const steps =
    isError || (held && (retriedId === creationId || elapsedMs >= 3_000)) ? (
      <WorktreeSetupSteps
        steps={deriveWorktreeSetupSteps(entry, now)}
        agentLabel={agentLabel}
        error={isError ? (repair.message ?? failureText(entry, t)) : null}
        errorHelp={repair.state ? undefined : entry.errorHelp}
        onRetry={
          entry.outcomeUnknown
            ? undefined
            : () => {
                setRetriedId(creationId)
                retryBackgroundWorktreeCreation(creationId)
              }
        }
        onRepair={repair.state === 'rejected' ? repair.openRepair : undefined}
        onSkipSetup={
          !repair.state && needsSetupDecision(entry)
            ? () => retryWithoutSetup(creationId)
            : undefined
        }
        onDismiss={dismiss}
      />
    ) : null

  const syntaxColorScheme = normalizeSyntaxColorScheme(appearanceStyle.colorScheme)

  return (
    // data-creation-surface: the app-rail shell paints this with the frame, like a real tab group's canvas (main.css).
    <div data-creation-surface="" className="absolute inset-0 flex flex-col bg-background">
      <WorktreeCreationTabStrip
        title={pendingCreationTitle(entry, t)}
        isError={isError}
        reserveCollapsedSidebarHeaderSpace={reserveCollapsedSidebarHeaderSpace}
        onCancel={dismiss}
      />
      <PaneCard>
        {/* Like a started chat's pane: without this owner the composer's file-drop claim has nowhere to register. */}
        <NativeChatPaneFileDropSurface className="relative flex min-h-0 w-full flex-1 flex-col">
          <div
            data-native-chat-root="true"
            className={cn(
              NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
              appearanceStyle.colorScheme === 'dark'
                ? 'nc-d'
                : appearanceStyle.colorScheme === 'light'
                  ? 'nc-l'
                  : undefined,
              'flex min-h-0 w-full flex-1 flex-col [container-type:size]'
            )}
            style={appearanceStyle}
            data-native-chat-scheme={appearanceStyle.colorScheme}
            data-native-chat-own-messages={ownMessageSide}
          >
            <SyntaxColorSchemeContext.Provider value={syntaxColorScheme}>
              <div className="relative flex min-h-0 flex-1 flex-col bg-chat-canvas">
                {held || isError ? (
                  <div
                    data-native-chat-scroll=""
                    className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable_both-edges]"
                  >
                    <div className={nativeChatTranscriptOuterClass()}>
                      <div className={NATIVE_CHAT_TRANSCRIPT_COLUMN_CLASS}>
                        {heldMessage !== null ? (
                          <HeldMessageRow
                            creationId={creationId}
                            text={heldMessage}
                            images={entry.heldChatAttachments}
                            launchHostId={
                              entry.heldChatMessage === undefined ? executionHostId : undefined
                            }
                          />
                        ) : null}
                        {steps}
                        {/* Mounted while empty, so its text is announced when it arrives. */}
                        <div
                          role="status"
                          className="flex items-center justify-center gap-2 text-xs tabular-nums text-chat-foreground-faint"
                        >
                          {!steps && elapsedMs >= 1_000 ? (
                            <>
                              <Loader2 aria-hidden className="size-3.5 shrink-0 animate-spin" />
                              {handedOff
                                ? t(
                                    'auto.components.worktree.creation.PendingNativeChatCreation.openingChat',
                                    'Opening chat…'
                                  )
                                : getCreationProgressLabel(entry, t)}
                              <span aria-hidden className="whitespace-nowrap opacity-70">
                                {formatElapsedTime(elapsedMs, t)}
                              </span>
                            </>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  // Before the first message the steps card is absent, so the empty chat carries the workspace loader.
                  <NativeChatEmptyState
                    kind="empty"
                    agent={agent}
                    status={<PendingCreationStatusLine entry={entry} />}
                  />
                )}
              </div>
              <PendingCreationQueuedMessages
                creationId={creationId}
                messages={entry.queuedChatMessages}
                locked={handedOff}
                onRemoved={() => composerRef.current?.focus()}
              />
              <NativeChatComposer
                ref={composerRef}
                terminalTabId={tabId}
                paneKey={`${tabId}:composer`}
                draftScopeKey={pendingCreationChatDraftScopeKey(creationId)}
                targetPtyId={null}
                agent={agent}
                structuredTransport={transport}
                notices={notices}
                workspacePending
              />
            </SyntaxColorSchemeContext.Provider>
          </div>
        </NativeChatPaneFileDropSurface>
      </PaneCard>
      {repair.dialog}
    </div>
  )
}

const HeldMessageRow = React.memo(function HeldMessageRow({
  creationId,
  text,
  images,
  launchHostId
}: {
  launchHostId?: ExecutionHostId
  creationId: string
  text: string
  images?: readonly NativeChatComposerDraftImage[]
}): React.JSX.Element {
  const rowRef = React.useRef<HTMLDivElement | null>(null)
  const message = React.useMemo(
    () => pendingNativeChatHeldMessage(creationId, text, images),
    [creationId, images, text]
  )
  // Launch images already live on the selected host. Pasting into this pane uses its staging scope.
  const imageContext = React.useMemo(() => {
    if (!images?.length || images.some((image) => image.connectionId)) {
      return null
    }
    const host = parseExecutionHostId(launchHostId)
    if (host?.kind !== 'runtime') {
      return host?.kind === 'local' ? LOCAL_STAGED_IMAGE_CONTEXT : null
    }
    const { environmentId } = host
    return {
      target: { kind: 'environment' as const, environmentId },
      worktreeId: null,
      worktreePath: null,
      expectedEnvironmentPairingRevision: getRuntimeEnvironmentRegistration(environmentId)?.revision
    }
  }, [images, launchHostId])
  const { markdown, prose } = deriveNativeChatRowContent(message.blocks)
  return (
    <NativeChatUserMessageRow
      message={message}
      runtimeContext={imageContext}
      pendingStagedScope={pendingCreationChatDraftScopeKey(creationId)}
      markdown={markdown}
      prose={prose}
      rowRef={rowRef}
      onRefolded={() => {}}
    />
  )
})
