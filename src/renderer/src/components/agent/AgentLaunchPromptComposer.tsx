import { useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { getNativeChatStagedFilePaths } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { stagedInputPaths } from '@/store/native-chat/drafts/native-chat-staged-upload-queue'
import {
  launchPromptFileStaging,
  launchPromptText,
  uploadLaunchPromptFiles
} from './launch-prompt-attachments'
import { formatNativeChatFileReference } from '#shared/native-chat/input/composer/agent-image-paste'
import { useTranslate } from '@/i18n/use-translate'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { NativeChatComposer } from '../native-chat/composer/NativeChatComposer'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import type { NativeChatStructuredComposerTransport } from '../native-chat/composer/submit/native-chat-structured-composer-transport'
import type { NativeChatComposerDraftImage } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type { NativeChatComposerNotice } from '../native-chat/composer/controls/native-chat-composer-notice'
import { nativeChatLocalAttachmentUnsupportedNotice } from '../native-chat/attachments/intake/native-chat-attachment-notices'
import { useNativeChatComposerError } from '../native-chat/composer/controls/use-native-chat-composer-notice'
import {
  currentDraftScope,
  nativeChatLaunchPromptDraftScopeKey
} from '@/store/native-chat/drafts/native-chat-launch-draft-source'
import {
  readNativeChatComposerDraft,
  clearNativeChatComposerDraftIfUnchanged
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { getNativeChatAgentProfile } from '#shared/native-chat/input/commands/native-chat-agent-profiles'
import type { SessionOptionsSurface } from '#shared/native-chat/input/native-chat-session-options'
import type { NativeChatLaunchToolbar } from '../native-chat/composer/native-chat-composer-types'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'
import { terminalPendingLabel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import {
  runLaunchPromptWhenReady,
  createEmptyLaunchPromptSubmit,
  type LaunchPromptReadiness
} from './launch-prompt-send-gate'

const NO_OPTIONS_SURFACE: SessionOptionsSurface = {
  getSnapshot: () => [],
  setOption: async () => ({ snapshot: [] }),
  invokeAction: async () => ({ snapshot: [] }),
  subscribe: () => () => {}
}
const NO_COMMAND_CAUSES = {
  working: false,
  prompt: false,
  background: false,
  sending: false,
  retry: false
} as const

function launchPromptRefusalNotice(t: ReturnType<typeof useTranslate>): string {
  return t(
    'components.native-chat.composer.sendTemporarilyBlocked',
    "Can't send right now — wait for the current action to finish"
  )
}

/** One prompt per agent and workspace owner, kept while the panel closes and reopens. */
export function agentLaunchPromptScopeKey(entry: AgentPickerEntry): string {
  return nativeChatLaunchPromptDraftScopeKey(
    entry.worktreeId ?? '',
    entry.agent,
    entry.rows[0]?.executionHostId ?? 'local'
  )
}

type LaunchPromptProps = {
  composerRef: Ref<NativeChatComposerHandle>
  disabled?: boolean
  pendingDefaultSurface?: boolean
  onUploadingChange?: (uploading: boolean) => void
  /** The files did not get through, so nothing was launched; the box says why. */
  onUploadFailed?: () => void
  /** Fixes what the launch runs and where it opens, so an upload cannot change either.
   *  Images come only to a page's box; `[Image #N]` in the prompt is the Nth of them. */
  captureLaunch: () => ((
    prompt: string,
    images: readonly NativeChatComposerDraftImage[]
  ) => boolean | void | Promise<boolean>) & { readLaunchReadiness?: () => LaunchPromptReadiness }
}

/** The chat composer as a launch's first prompt: sending it is the launch, so nothing reaches a session. */
export function LaunchPromptComposer({
  scopeKey,
  agent,
  worktreeId,
  skillHostId,
  skillRepoId,
  hostId,
  holdsFiles = false,
  placeholder,
  toolbar,
  composerRef,
  disabled,
  pendingDefaultSurface,
  onUploadingChange,
  onUploadFailed,
  captureLaunch
}: LaunchPromptProps & {
  scopeKey: string
  agent: string
  /** Whose files and skills the prompt can name. */
  worktreeId: string | undefined
  /** Whose skills the prompt can name while there is no worktree. */
  skillHostId?: ExecutionHostId | null
  skillRepoId?: string
  /** Attaches files to the draft while no workspace on this machine is known yet. */
  holdsFiles?: boolean
  hostId?: ExecutionHostId | null
  placeholder: string
  toolbar?: NativeChatLaunchToolbar
}): React.JSX.Element {
  const t = useTranslate()
  const ownerEnvironmentId = useAppStoreFields(workspaceOwnerKeys, (state) =>
    runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
  )
  const host = parseExecutionHostId(hostId)
  const runtimeEnvironmentId = host
    ? host.kind === 'runtime'
      ? host.environmentId
      : null
    : ownerEnvironmentId
  const remote = Boolean(runtimeEnvironmentId || host?.kind === 'ssh')
  const [uploading, setUploading] = useState(false)
  const destination = useMemo(
    () => ({ worktreeId, runtimeEnvironmentId, hostId, agent, scopeKey }),
    [worktreeId, runtimeEnvironmentId, hostId, agent, scopeKey]
  )
  const active = useRef<typeof destination | null>(null)
  useLayoutEffect(() => {
    active.current = destination
    return () => {
      active.current = null
    }
  }, [destination])
  const { composerError, reportComposerError } = useNativeChatComposerError(NO_COMMAND_CAUSES)
  // A page keeps its box and says itself what is missing, so the box adds no refusal of its own.
  const keptByPage = useRef(false)
  const onPage = toolbar !== undefined
  const pageHoldsFiles = holdsFiles || Boolean(onPage && hostId === 'local' && worktreeId)
  // Ephemeral VMs and direct SSH hosts cannot read local client paths before launch.
  const attachmentUnsupported =
    onPage && (host?.kind === 'ssh' || (!remote && !pageHoldsFiles && !worktreeId))
  const transport = useMemo(
    (): NativeChatStructuredComposerTransport => ({
      capturePresentation: () => () => true,
      // Commands go to the agent in its first prompt, as typed.
      dispatchCommand: async () => ({ handled: false, accepted: false, error: null }),
      send: (typed, attachments, request) => {
        if (disabled || uploading) {
          keptByPage.current = onPage
          return false
        }
        const text =
          typed.trim() || !onPage ? typed : attachments.map((_, i) => `[Image #${i + 1}]`).join(' ')
        // Launches carry text only; name the exact selected files instead of losing skill identity.
        const skills = request?.skills ?? []
        const prompt = skills.length
          ? `${text}\n\nUse these selected skill files:\n${skills
              .map(({ name, path }) => `${name}: ${formatNativeChatFileReference(path)}`)
              .join('\n')}`
          : text
        const input = { text: prompt, attachments }
        const launchCaptured = captureLaunch()
        return runLaunchPromptWhenReady(
          launchCaptured,
          () => {
            const launch = (prepared: typeof input) => {
              const result = onPage
                ? launchCaptured(
                    prepared.text,
                    prepared.attachments.map(({ id, path, connectionId }) => ({
                      id,
                      path,
                      ...(connectionId ? { connectionId } : {})
                    }))
                  )
                : launchCaptured(launchPromptText(prepared), [])
              keptByPage.current = onPage && result === false
              return result instanceof Promise ? result : result !== false
            }
            if (!remote && !attachmentUnsupported) {
              return launch(input)
            }
            const staged = new Set(getNativeChatStagedFilePaths(currentDraftScope(scopeKey)))
            for (const attachment of input.attachments) {
              if (!attachment.connectionId && attachment.path) {
                staged.add(attachment.path)
              }
            }
            if (!staged.size) {
              return launch(input)
            }
            const paths = stagedInputPaths(staged, input)
            if (!paths.length) {
              return launch(input)
            }
            if (attachmentUnsupported) {
              return Promise.reject(new Error(nativeChatLocalAttachmentUnsupportedNotice()))
            }
            const showUploading = (next: boolean): void => {
              setUploading(next)
              onUploadingChange?.(next)
            }
            showUploading(true)
            return uploadLaunchPromptFiles(
              input,
              paths,
              worktreeId,
              runtimeEnvironmentId,
              () => active.current === destination
            )
              .then(launch, (error: unknown) => {
                onUploadFailed?.()
                throw error
              })
              .finally(() => showUploading(false))
          },
          (reason) => {
            keptByPage.current = reason === 'default-surface-pending'
          }
        )
      },
      optionsSurface: NO_OPTIONS_SURFACE,
      optionSnapshot: [],
      // A launch card carries text: an attached image goes by its path, as for agents without image input.
      acceptsImages: onPage,
      preserveImageReferences: !onPage,
      ...(worktreeId ? { worktreeId } : {}),
      ...(skillHostId ? { skillHostId } : {}),
      ...(skillRepoId ? { skillRepoId } : {}),
      keepDraftUntilAccepted: remote || attachmentUnsupported || pendingDefaultSurface === true,
      ...(pageHoldsFiles
        ? { attachmentStagingScope: currentDraftScope(scopeKey) }
        : attachmentUnsupported
          ? {
              sessionPending: true,
              sessionPendingNotice: nativeChatLocalAttachmentUnsupportedNotice()
            }
          : launchPromptFileStaging(runtimeEnvironmentId, scopeKey, worktreeId)),
      onError: (message, detail) => {
        if (keptByPage.current) {
          keptByPage.current = false
          return
        }
        reportComposerError(message, detail)
      },
      runtime: runtimeEnvironmentId || attachmentUnsupported ? 'remote' : 'local',
      sessionId: scopeKey,
      runtimeEnvironmentId
    }),
    [
      disabled,
      uploading,
      destination,
      remote,
      pendingDefaultSurface,
      pageHoldsFiles,
      attachmentUnsupported,
      captureLaunch,
      onUploadingChange,
      onUploadFailed,
      onPage,
      reportComposerError,
      runtimeEnvironmentId,
      scopeKey,
      worktreeId,
      skillHostId,
      skillRepoId
    ]
  )
  const notices = useMemo(
    (): NativeChatComposerNotice[] => [
      ...(pendingDefaultSurface
        ? [
            {
              key: 'host-default-pending',
              kind: 'host' as const,
              tone: 'muted' as const,
              text: terminalPendingLabel()
            }
          ]
        : []),
      ...(composerError
        ? [{ key: 'composer-error', kind: 'error' as const, ...composerError }]
        : [])
    ],
    [composerError, pendingDefaultSurface]
  )
  const launchPrompt = useMemo(
    () => ({
      onEmptySubmit: () =>
        createEmptyLaunchPromptSubmit(
          Boolean(disabled || uploading),
          captureLaunch,
          () => readNativeChatComposerDraft(scopeKey),
          (submitted) => clearNativeChatComposerDraftIfUnchanged(scopeKey, submitted),
          () => transport.onError(launchPromptRefusalNotice(t))
        )(),
      placeholder,
      ...(toolbar ? { toolbar } : {})
    }),
    [disabled, uploading, captureLaunch, placeholder, scopeKey, toolbar, transport, t]
  )
  return (
    <NativeChatComposer
      ref={composerRef}
      terminalTabId={scopeKey}
      paneKey={scopeKey}
      draftScopeKey={scopeKey}
      targetPtyId={null}
      agent={agent}
      // On a page only the send is blocked, so the task can still be written.
      canSend={!uploading && (onPage || !disabled)}
      structuredTransport={transport}
      notices={notices}
      launchPrompt={launchPrompt}
    />
  )
}

/** An agent's launch card's first prompt. */
export function AgentLaunchPromptComposer({
  entry,
  ...props
}: LaunchPromptProps & { entry: AgentPickerEntry }): React.JSX.Element {
  const t = useTranslate()
  return (
    <LaunchPromptComposer
      {...props}
      scopeKey={agentLaunchPromptScopeKey(entry)}
      agent={entry.agent}
      worktreeId={entry.worktreeId}
      hostId={entry.rows[0]?.executionHostId}
      placeholder={
        getNativeChatAgentProfile(entry.agent)
          ? t(
              'agentPicker.launchPromptPlaceholder',
              'What should {{agent}} do? / for skills, @ for files',
              { agent: entry.label }
            )
          : t(
              'agentPicker.launchPromptPlaceholderFilesOnly',
              'What should {{agent}} do? @ for files',
              { agent: entry.label }
            )
      }
    />
  )
}
