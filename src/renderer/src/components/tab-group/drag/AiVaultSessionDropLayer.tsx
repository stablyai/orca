import {
  antigravityTranscriptReferencePrompt,
  isAntigravityReferenceSession
} from '#shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { getAiVaultResumeWorkspaceWslDistro } from '@/lib/agent-session/resume/history/ai-vault-resume-shell'
import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { toast } from 'sonner'
import { canResumeAiVaultSessionOnTarget } from '../../../../../shared/ai-vault/resume/ai-vault-resume-target'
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
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import {
  historySessionToStart,
  type HistorySession
} from '@/lib/agent-session/resume/history/confirm-old-folder-resume'
import { aiVaultResumeUsesOldFolder } from '#shared/ai-vault/resume/ai-vault-moved-folder'
import { launchAiVaultSessionInNewTab } from '@/lib/agent-session/resume/history/launch-ai-vault-session'
import { prepareAiVaultTerminalResumeRequest } from '@/lib/agent-session/resume/history/ai-vault-session-resume-preparation'
import { describeAiVaultResumeFailure } from '@/lib/agent-session/resume/history/ai-vault-resume-refusal'
import { useAppStore } from '@/store/index'
import { resolveDropZone } from './tab-drop-zone'
import { translate } from '@/i18n/i18n'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import type { TabDropZone } from './tab-drag-data'

type PaneDropTarget = {
  groupId: string
  zone: TabDropZone
  overlayStyle: CSSProperties
}

function getZoneOverlayStyle(rect: DOMRect, layerRect: DOMRect, zone: TabDropZone): CSSProperties {
  const left = rect.left - layerRect.left
  const top = rect.top - layerRect.top
  const width = rect.width
  const height = rect.height

  switch (zone) {
    case 'up':
      return { left, top, width, height: height / 2 }
    case 'down':
      return { left, top: top + height / 2, width, height: height / 2 }
    case 'left':
      return { left, top, width: width / 2, height }
    case 'right':
      return { left: left + width / 2, top, width: width / 2, height }
    case 'center':
      return { left, top, width, height }
  }
}

function containsPoint(rect: DOMRect, x: number, y: number): boolean {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
}

function resolvePaneDropTarget(
  worktreeId: string,
  layerRect: DOMRect,
  point: { x: number; y: number }
): PaneDropTarget | null {
  const elements = Array.from(
    document.querySelectorAll<HTMLElement>('[data-tab-group-body-id][data-worktree-id]')
  )
  for (const element of elements) {
    if (element.dataset.worktreeId !== worktreeId) {
      continue
    }
    const groupId = element.dataset.tabGroupBodyId
    const rect = element.getBoundingClientRect()
    if (!groupId || rect.width <= 0 || rect.height <= 0 || !containsPoint(rect, point.x, point.y)) {
      continue
    }
    const zone = resolveDropZone(rect, point)
    return {
      groupId,
      zone,
      overlayStyle: getZoneOverlayStyle(rect, layerRect, zone)
    }
  }
  return null
}

export default function AiVaultSessionDropLayer({
  worktreeId,
  enabled
}: {
  worktreeId: string
  enabled: boolean
}): React.JSX.Element {
  const confirm = useContext(ConfirmationDialogContext)
  const [isDragActive, setIsDragActive] = useState(false)
  const [target, setTarget] = useState<PaneDropTarget | null>(null)
  const layerRef = useRef<HTMLDivElement>(null)

  const clearDragState = useCallback(() => {
    setIsDragActive(false)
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

      const layerRect = layerRef.current?.getBoundingClientRect()
      const wasInsideLayer = layerRect ? containsPoint(layerRect, point.x, point.y) : false
      const dropTarget = updateTarget(dataTransfer, point) ?? target
      const payload = readAiVaultSessionDragData(dataTransfer)
      clearDragState()
      if (!dropTarget) {
        if (wasInsideLayer) {
          toast.error(
            translate(
              'auto.components.tab.group.AiVaultSessionDropLayer.dropOntoTerminalPane',
              'Drop onto a terminal pane to resume this session.'
            )
          )
        }
        return wasInsideLayer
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
      const request = {
        agent: payload.agent,
        sessionId: payload.sessionId,
        filePath: payload.sessionFilePath,
        executionHostId: payload.sessionExecutionHostId,
        codexHome: payload.codexHome ?? null
      }
      const row: HistorySession = {
        ...request,
        cwd: payload.sessionCwd ?? null,
        ...payload.chatFolder
      }
      void historySessionToStart(row, confirm)
        .then(
          async (session) =>
            session && { session, result: await prepareAiVaultTerminalResumeRequest(request) }
        )
        .then((allowed) => {
          if (!allowed) {
            return
          }
          const { session, result } = allowed
          const movedTo = aiVaultResumeUsesOldFolder(session) ? undefined : session.movedTo
          const cwd = movedTo?.cwd ?? payload.sessionCwd
          const startup =
            result.useRealCodexHome && !movedTo
              ? payload.realHomeStartup
              : movedTo || result.substituteCodexHome || result.installedAgentCommand
                ? buildAiVaultPreparedDropStartup({
                    state: useAppStore.getState(),
                    payload,
                    prepared: result,
                    movedTo,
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
            ...(cwd ? { cwd } : {}),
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
    [clearDragState, confirm, target, updateTarget, worktreeId]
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
      }
    }

    const handleWindowDrop = (event: DragEvent): void => {
      if (!event.dataTransfer || !hasAiVaultSessionDragData(event.dataTransfer)) {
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
  }, [clearDragState, enabled, handleSessionDrop])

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
      event.dataTransfer.dropEffect = nextTarget ? 'copy' : 'none'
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
        isDragActive ? 'pointer-events-auto' : 'pointer-events-none'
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
