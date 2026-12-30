import {
  antigravityTranscriptReferencePrompt,
  isAntigravityReferenceSession
} from '#shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { getAiVaultResumeWorkspaceWslDistro } from '@/lib/agent-session/resume/history/ai-vault-resume-shell'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { canResumeAiVaultSessionOnTarget } from '../../../../../shared/ai-vault/resume/ai-vault-resume-target'
import {
  conversationReferenceDropTarget,
  forwardConversationReferenceDrop
} from '@/lib/conversation-reference-drop-target'
import { hasConversationReferenceDragData } from '@/lib/conversation-reference-drag'
import {
  getAiVaultResumeWorkspaceExecutionHostId,
  getAiVaultResumeWorkspaceTargetStatus
} from '@/lib/agent-session/resume/history/ai-vault-resume-target'
import {
  AI_VAULT_SESSION_DRAG_END_EVENT,
  AI_VAULT_SESSION_DRAG_START_EVENT,
  clearAiVaultSessionDragData,
  hasAiVaultSessionDragData,
  readAiVaultSessionDragData
} from '@/lib/agent-session/resume/history/ai-vault-session-drag'
import { buildAiVaultPreparedDropStartup } from '@/lib/agent-session/resume/history/ai-vault-resume-command'
import { getAiVaultAgentProviderSession } from '../../../../../shared/ai-vault/resume/ai-vault-resume-startup'
import { launchAiVaultSessionInNewTab } from '@/lib/agent-session/resume/history/launch-ai-vault-session'
import { prepareAiVaultTerminalResumeRequest } from '@/lib/agent-session/resume/history/ai-vault-session-resume-preparation'
import { describeAiVaultResumeFailure } from '@/lib/agent-session/resume/history/ai-vault-resume-refusal'
import { useAppStore } from '@/store/index'
import {
  containsPoint,
  resolvePaneDropTarget,
  type PaneDropTarget
} from './ai-vault-pane-drop-target'
import { translate } from '@/i18n/i18n'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'

function handleReferenceDrop(
  event: DragEvent,
  transfer: DataTransfer,
  clearDragState: () => void
): boolean {
  if (forwardConversationReferenceDrop(event)) {
    clearDragState()
    return true
  }
  if (hasAiVaultSessionDragData(transfer)) {
    return false
  }
  if (hasConversationReferenceDragData(transfer) && !event.defaultPrevented) {
    event.preventDefault()
    event.stopPropagation()
    toast.error(
      translate(
        'components.native-chat.conversationReference.drag',
        'Drag into a message to reference this conversation'
      )
    )
  }
  return true
}

export default function AiVaultSessionDropLayer({
  worktreeId,
  enabled
}: {
  worktreeId: string
  enabled: boolean
}): React.JSX.Element {
  const [isDragActive, setIsDragActive] = useState(false)
  const [overComposer, setOverComposer] = useState(false)
  const [target, setTarget] = useState<PaneDropTarget | null>(null)
  const layerRef = useRef<HTMLDivElement>(null)

  const clearDragState = useCallback(() => {
    setIsDragActive(false)
    setOverComposer(false)
    setTarget(null)
    clearAiVaultSessionDragData()
  }, [])

  const updateTarget = useCallback(
    (
      dataTransfer: DataTransfer,
      point: {
        x: number
        y: number
      }
    ): PaneDropTarget | null => {
      if (!hasAiVaultSessionDragData(dataTransfer)) {
        setTarget(null)
        return null
      }
      const layerElement = layerRef.current
      if (!layerElement) {
        setTarget(null)
        return null
      }
      const layerRect = layerElement.getBoundingClientRect()
      const hasReference = hasConversationReferenceDragData(dataTransfer)
      const composer = conversationReferenceDropTarget(point)
      setOverComposer(hasReference && composer !== null)
      if (composer) {
        setTarget(null)
        return null
      }
      const nextTarget = resolvePaneDropTarget(worktreeId, layerRect, {
        x: point.x,
        y: point.y
      })
      setTarget((current) => {
        if (
          current?.groupId === nextTarget?.groupId &&
          current?.zone === nextTarget?.zone &&
          current?.overlayStyle.left === nextTarget?.overlayStyle.left &&
          current?.overlayStyle.top === nextTarget?.overlayStyle.top &&
          current?.overlayStyle.width === nextTarget?.overlayStyle.width &&
          current?.overlayStyle.height === nextTarget?.overlayStyle.height
        ) {
          return current
        }
        return nextTarget
      })
      return nextTarget
    },
    [worktreeId]
  )

  const handleSessionDrop = useCallback(
    (
      dataTransfer: DataTransfer,
      point: {
        x: number
        y: number
      }
    ): boolean => {
      if (!hasAiVaultSessionDragData(dataTransfer)) {
        return false
      }

      const overComposerTarget = conversationReferenceDropTarget(point) !== null
      if (hasConversationReferenceDragData(dataTransfer) && overComposerTarget) {
        return false
      }

      const layerRect = layerRef.current?.getBoundingClientRect()
      const wasInsideLayer = layerRect ? containsPoint(layerRect, point.x, point.y) : false
      const dropTarget = overComposerTarget ? null : (updateTarget(dataTransfer, point) ?? target)
      const payload = readAiVaultSessionDragData(dataTransfer)
      clearDragState()
      if (!dropTarget) {
        if (wasInsideLayer || overComposerTarget) {
          toast.error(
            translate(
              'auto.components.tab.group.AiVaultSessionDropLayer.dropOntoTerminalPane',
              'Drop onto a terminal pane to resume this session.'
            )
          )
        }
        return wasInsideLayer || overComposerTarget
      }
      if (!payload) {
        toast.error(
          translate(
            'auto.components.tab.group.AiVaultSessionDropLayer.couldNotReadPayload',
            'Could not read the session drag payload.'
          )
        )
        return true
      }
      if (payload.structuredSession) {
        // Use Resume’s reveal path because activating a chat by ID alone cannot reopen its closed tab.
        void activateAiVaultStructuredSession({
          ...payload,
          executionHostId: payload.sessionExecutionHostId
        })
        return true
      }

      const state = useAppStore.getState()
      const targetStatus = getAiVaultResumeWorkspaceTargetStatus(state, worktreeId)
      const targetExecutionHostId = getAiVaultResumeWorkspaceExecutionHostId(state, worktreeId)
      if (targetStatus === 'unknown') {
        toast.error(
          translate(
            'auto.components.tab.group.AiVaultSessionDropLayer.openSupportedWorkspace',
            'Open a workspace before resuming a session.'
          )
        )
        return true
      }
      if (
        !canResumeAiVaultSessionOnTarget({
          sessionFilePath: payload.sessionFilePath ?? null,
          sessionExecutionHostId: payload.sessionExecutionHostId ?? null,
          targetStatus,
          targetExecutionHostId,
          targetWslDistro: getAiVaultResumeWorkspaceWslDistro(state, worktreeId)
        })
      ) {
        toast.error(
          translate(
            'auto.components.tab.group.AiVaultSessionDropLayer.sessionHostMismatchUnsupported',
            'This session belongs to a different host. Drop it onto a workspace on the same host.'
          )
        )
        return true
      }

      const showQueuedToast = (): void => {
        toast.success(
          translate(
            'auto.components.tab.group.AiVaultSessionDropLayer.sessionQueued',
            'Session queued'
          )
        )
      }
      if (!payload.sessionFilePath || !payload.sessionExecutionHostId) {
        toast.error(
          translate(
            'auto.components.tab.group.AiVaultSessionDropLayer.oldPayload',
            'This session was dragged from an older Orca window. Resume it from Session History instead.'
          )
        )
        return true
      }
      const preparation = prepareAiVaultTerminalResumeRequest({
        agent: payload.agent,
        sessionId: payload.sessionId,
        filePath: payload.sessionFilePath,
        executionHostId: payload.sessionExecutionHostId,
        codexHome: payload.codexHome ?? null
      })
      void preparation
        .then((result) => {
          const startup = result.useRealCodexHome
            ? payload.realHomeStartup
            : result.substituteCodexHome || result.installedAgentCommand
              ? buildAiVaultPreparedDropStartup({
                  state: useAppStore.getState(),
                  payload,
                  prepared: result,
                  worktreeId
                })
              : payload
          if (!startup) {
            // Refuse old payloads that cannot repin the startup command; silently using another account’s home is unsafe.
            throw new Error(
              result.substituteCodexHome
                ? translate(
                    'auto.components.tab.group.AiVaultSessionDropLayer.legacyDragCannotRetarget',
                    'This session was dragged from an older Orca window, so Orca cannot retarget it to the selected Codex account. Resume it from the Session History panel instead.'
                  )
                : translate(
                    'auto.components.tab.group.AiVaultSessionDropLayer.legacyDragPrepareFailed',
                    'Orca could not prepare this legacy Codex session. Retry resume.'
                  )
            )
          }
          const providerSession = getAiVaultAgentProviderSession({
            agent: payload.agent,
            sessionId: payload.sessionId,
            filePath: payload.sessionFilePath
          })
          const launchResult = launchAiVaultSessionInNewTab({
            agent: payload.agent,
            worktreeId,
            command: startup.command,
            ...(payload.sessionCwd ? { cwd: payload.sessionCwd } : {}),
            ...(startup.env ? { env: startup.env } : {}),
            ...(startup.envToDelete ? { envToDelete: startup.envToDelete } : {}),
            ...(startup.launchConfig ? { launchConfig: startup.launchConfig } : {}),
            ...(providerSession ? { providerSession } : {}),
            ...(isAntigravityReferenceSession({
              agent: payload.agent,
              filePath: payload.sessionFilePath
            }) && payload.sessionFilePath
              ? { prompt: antigravityTranscriptReferencePrompt(payload.sessionFilePath) }
              : {}),
            ...(payload.sessionTitle
              ? { aiVaultTitle: { title: payload.sessionTitle, kind: payload.sessionTitleKind } }
              : {}),
            targetGroupId: dropTarget.groupId,
            splitDirection: dropTarget.zone === 'center' ? undefined : dropTarget.zone
          })
          if (launchResult.tabId === null) {
            void launchResult.runtimeLaunch.then((outcome) => {
              if (outcome.status === 'failed') {
                toast.error(
                  (outcome.message
                    ? describeAiVaultResumeFailure(new Error(outcome.message), payload.agent)
                    : null) ||
                    translate(
                      'auto.lib.launch.agent.in.new.tab.11cce5cc77',
                      'Could not launch {{value0}} in a new terminal.',
                      { value0: payload.agent }
                    )
                )
                return
              }
              showQueuedToast()
            })
            return
          }
          showQueuedToast()
        })
        .catch((error: unknown) => {
          toast.error(describeAiVaultResumeFailure(error, payload.agent))
        })
      return true
    },
    [clearDragState, target, updateTarget, worktreeId]
  )

  useEffect(() => {
    if (!enabled) {
      clearDragState()
      return
    }

    const markDragActive = (): void => {
      setIsDragActive(true)
    }

    const markIfVaultDrag = (event: DragEvent): void => {
      if (event.dataTransfer && hasAiVaultSessionDragData(event.dataTransfer)) {
        markDragActive()
        updateTarget(event.dataTransfer, { x: event.clientX, y: event.clientY })
      } else if (event.dataTransfer && hasConversationReferenceDragData(event.dataTransfer)) {
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
      }
    }

    const handleWindowDrop = (event: DragEvent): void => {
      if (!event.dataTransfer || handleReferenceDrop(event, event.dataTransfer, clearDragState)) {
        return
      }
      // Electron sometimes accepts dragover on the overlay but skips React's
      // delegated drop handler; capture keeps the visible target and action in sync.
      if (handleSessionDrop(event.dataTransfer, { x: event.clientX, y: event.clientY })) {
        event.preventDefault()
        event.stopPropagation()
      }
    }

    window.addEventListener('dragenter', markIfVaultDrag, true)
    window.addEventListener('dragover', markIfVaultDrag, true)
    window.addEventListener('drop', handleWindowDrop, true)
    window.addEventListener('drop', clearDragState)
    window.addEventListener('dragend', clearDragState, true)
    window.addEventListener(AI_VAULT_SESSION_DRAG_START_EVENT, markDragActive)
    window.addEventListener(AI_VAULT_SESSION_DRAG_END_EVENT, clearDragState)
    return () => {
      window.removeEventListener('dragenter', markIfVaultDrag, true)
      window.removeEventListener('dragover', markIfVaultDrag, true)
      window.removeEventListener('drop', handleWindowDrop, true)
      window.removeEventListener('drop', clearDragState)
      window.removeEventListener('dragend', clearDragState, true)
      window.removeEventListener(AI_VAULT_SESSION_DRAG_START_EVENT, markDragActive)
      window.removeEventListener(AI_VAULT_SESSION_DRAG_END_EVENT, clearDragState)
    }
  }, [clearDragState, enabled, handleSessionDrop, updateTarget])

  const handleDragOver = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!hasAiVaultSessionDragData(event.dataTransfer)) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      setIsDragActive(true)
      const nextTarget = updateTarget(event.dataTransfer, {
        x: event.clientX,
        y: event.clientY
      })
      // Why: the layer stands over a composer until it re-renders; a drop there is forwarded or explained.
      event.dataTransfer.dropEffect =
        nextTarget || conversationReferenceDropTarget({ x: event.clientX, y: event.clientY })
          ? 'copy'
          : 'none'
    },
    [updateTarget]
  )

  const handleDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!hasAiVaultSessionDragData(event.dataTransfer)) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      handleSessionDrop(event.dataTransfer, {
        x: event.clientX,
        y: event.clientY
      })
    },
    [handleSessionDrop]
  )

  const handleDragLeave = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    const relatedTarget = event.relatedTarget
    if (relatedTarget instanceof Node && event.currentTarget.contains(relatedTarget)) {
      return
    }
    setTarget(null)
  }, [])

  return (
    <div
      ref={layerRef}
      aria-hidden="true"
      data-ai-vault-session-drop-layer="true"
      data-worktree-id={worktreeId}
      className={`absolute inset-0 z-[15] ${
        isDragActive && !overComposer ? 'pointer-events-auto' : 'pointer-events-none'
      }`}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      onDragLeave={handleDragLeave}
    >
      {isDragActive && target ? (
        <div className="tab-drop-overlay absolute" style={target.overlayStyle} />
      ) : null}
    </div>
  )
}
