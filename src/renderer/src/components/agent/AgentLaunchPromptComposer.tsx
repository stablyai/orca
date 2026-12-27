import { useMemo, useRef, type Ref } from 'react'
import { useAppStore } from '@/store'
import { formatNativeChatFileReference } from '../../../../shared/native-chat/input/composer/agent-image-paste'
import { useTranslate } from '@/i18n/use-translate'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { NativeChatComposer } from '../native-chat/composer/NativeChatComposer'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import type { NativeChatStructuredComposerTransport } from '../native-chat/composer/submit/native-chat-structured-composer-transport'
import type { NativeChatComposerDraftImage } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type { NativeChatComposerNotice } from '../native-chat/composer/controls/native-chat-composer-notice'
import { useNativeChatComposerError } from '../native-chat/composer/controls/use-native-chat-composer-notice'
import { nativeChatLaunchPromptDraftScopeKey } from '@/store/native-chat/drafts/native-chat-launch-draft-source'
import {
  readNativeChatComposerDraft,
  clearNativeChatComposerDraftIfUnchanged
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { getNativeChatAgentProfile } from '../../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import type { SessionOptionsSurface } from '../../../../shared/native-chat/input/native-chat-session-options'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { NativeChatLaunchToolbar } from '../native-chat/composer/native-chat-composer-types'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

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
  /** Images come only to a page's box; `[Image #N]` in the prompt is the Nth of them. */
  onLaunch: (
    prompt: string,
    images: readonly NativeChatComposerDraftImage[]
  ) => boolean | void | Promise<boolean>
}

/** The chat composer as a launch's first prompt: sending it is the launch, so nothing reaches a session. */
export function LaunchPromptComposer({
  scopeKey,
  agent,
  worktreeId,
  holdsFiles = false,
  placeholder,
  toolbar,
  composerRef,
  disabled,
  onLaunch
}: LaunchPromptProps & {
  scopeKey: string
  agent: TuiAgent
  /** Whose files and skills the prompt can name. */
  worktreeId: string | undefined
  /** Attaches files to the draft while no workspace on this machine is known yet. */
  holdsFiles?: boolean
  placeholder: string
  toolbar?: NativeChatLaunchToolbar
}): React.JSX.Element {
  const runtimeEnvironmentId = useAppStore((state) =>
    runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
  )
  const { composerError, reportComposerError } = useNativeChatComposerError(NO_COMMAND_CAUSES)
  // A page keeps its box and says itself what is missing, so the box adds no refusal of its own.
  const keptByPage = useRef(false)
  const onPage = toolbar !== undefined
  const transport = useMemo(
    (): NativeChatStructuredComposerTransport => ({
      capturePresentation: () => () => true,
      // Commands go to the agent in its first prompt, as typed.
      dispatchCommand: async () => ({ handled: false, accepted: false, error: null }),
      send: (typed, attachments, request) => {
        const text = typed.trim() ? typed : attachments.map((_, i) => `[Image #${i + 1}]`).join(' ')
        // Launches carry text only; name the exact selected files instead of losing skill identity.
        const skills = request?.skills ?? []
        const prompt = skills.length
          ? `${text}\n\nUse these selected skill files:\n${skills
              .map(({ name, path }) => `${name}: ${formatNativeChatFileReference(path)}`)
              .join('\n')}`
          : text
        const result = onLaunch(
          prompt,
          attachments.map(({ id, path, connectionId }) => ({
            id,
            path,
            ...(connectionId ? { connectionId } : {})
          }))
        )
        keptByPage.current = onPage && result === false
        return result instanceof Promise ? result : result !== false
      },
      optionsSurface: NO_OPTIONS_SURFACE,
      optionSnapshot: [],
      // A launch card carries text: an attached image goes by its path, as for agents without image input.
      acceptsImages: onPage,
      ...(worktreeId ? { worktreeId } : {}),
      ...(holdsFiles ? { attachmentStagingScope: scopeKey } : {}),
      onError: (message, detail) => {
        if (keptByPage.current) {
          keptByPage.current = false
          return
        }
        reportComposerError(message, detail)
      },
      runtime: runtimeEnvironmentId ? 'remote' : 'local',
      sessionId: scopeKey,
      runtimeEnvironmentId,
      // A paired server holds no session for this prompt to upload a file into yet.
      ...(runtimeEnvironmentId ? { sessionPending: true } : {})
    }),
    [holdsFiles, onLaunch, onPage, reportComposerError, runtimeEnvironmentId, scopeKey, worktreeId]
  )
  const notices = useMemo(
    (): NativeChatComposerNotice[] =>
      composerError ? [{ key: 'composer-error', kind: 'error', ...composerError }] : [],
    [composerError]
  )
  const launchPrompt = useMemo(
    () => ({
      onEmptySubmit: () => {
        const submitted = readNativeChatComposerDraft(scopeKey)
        if (onLaunch('', []) !== false) {
          clearNativeChatComposerDraftIfUnchanged(scopeKey, submitted)
        }
      },
      placeholder,
      ...(toolbar ? { toolbar } : {})
    }),
    [onLaunch, placeholder, scopeKey, toolbar]
  )
  return (
    <NativeChatComposer
      ref={composerRef}
      terminalTabId={scopeKey}
      paneKey={scopeKey}
      draftScopeKey={scopeKey}
      targetPtyId={null}
      agent={agent}
      canSend={!disabled}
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
