import { useCallback, useMemo, type Ref } from 'react'
import { useAppStore } from '@/store'
import { formatNativeChatFileReference } from '../../../../shared/native-chat/input/composer/agent-image-paste'
import { useTranslate } from '@/i18n/use-translate'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { NativeChatComposer } from '../native-chat/composer/NativeChatComposer'
import type { NativeChatComposerHandle } from '../native-chat/composer/native-chat-composer-types'
import type { NativeChatComposerSendIntent } from '../native-chat/composer/submit/native-chat-composer-send-intent'
import type { NativeChatStructuredComposerTransport } from '../native-chat/composer/submit/native-chat-structured-composer-transport'
import type { NativeChatComposerNotice } from '../native-chat/composer/controls/native-chat-composer-notice'
import { useNativeChatComposerError } from '../native-chat/composer/controls/use-native-chat-composer-notice'
import { nativeChatLaunchPromptDraftScopeKey } from '../native-chat/drafts/native-chat-launch-draft-source'
import {
  readNativeChatComposerDraft,
  clearNativeChatComposerDraftIfUnchanged
} from '../native-chat/drafts/native-chat-composer-draft-store'
import { getNativeChatAgentProfile } from '../../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import type { SessionOptionsSurface } from '../../../../shared/native-chat/input/native-chat-session-options'
import type {
  AgentPickerEntry,
  AgentPickerSurface
} from '../../../../shared/agent-launch/picker/agent-launch-picker'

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

/** The chat composer as a launch's first prompt: sending it is the launch, so nothing reaches a session. */
export function AgentLaunchPromptComposer({
  entry,
  composerRef,
  disabled,
  onLaunch
}: {
  entry: AgentPickerEntry
  composerRef: Ref<NativeChatComposerHandle>
  disabled?: boolean
  onLaunch: (prompt: string, surface?: AgentPickerSurface) => boolean | void | Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const scopeKey = agentLaunchPromptScopeKey(entry)
  const { worktreeId } = entry
  const runtimeEnvironmentId = useAppStore((state) =>
    runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
  )
  const { composerError, reportComposerError } = useNativeChatComposerError(NO_COMMAND_CAUSES)
  const resolveLaunchSurface = useCallback(
    (
      request?: Pick<NativeChatComposerSendIntent, 'alternate' | 'launchSurface'>
    ): AgentPickerSurface | null | undefined => {
      if (request?.launchSurface) {
        return request.launchSurface
      }
      if (!request?.alternate) {
        return undefined
      }
      return entry.surfaces.find((next) => next !== entry.defaultSurface) ?? null
    },
    [entry.defaultSurface, entry.surfaces]
  )
  const transport = useMemo(
    (): NativeChatStructuredComposerTransport => ({
      capturePresentation: () => () => true,
      defaultIntent: () => ({ launchSurface: entry.defaultSurface }),
      // Commands go to the agent in its first prompt, as typed.
      dispatchCommand: async () => ({ handled: false, accepted: false, error: null }),
      send: (text, _attachments, request) => {
        const surface = resolveLaunchSurface(request)
        if (surface === null) {
          return false
        }
        // Launches carry text only; name the exact selected files instead of losing skill identity.
        const skills = request?.skills ?? []
        const prompt = skills.length
          ? `${text}\n\nUse these selected skill files:\n${skills
              .map(({ name, path }) => `${name}: ${formatNativeChatFileReference(path)}`)
              .join('\n')}`
          : text
        const result = onLaunch(prompt, surface)
        return result instanceof Promise ? result : result !== false
      },
      optionsSurface: NO_OPTIONS_SURFACE,
      optionSnapshot: [],
      // A launch carries text: an attached image goes by its path, as for agents without image input.
      acceptsImages: false,
      ...(worktreeId ? { worktreeId } : {}),
      onError: reportComposerError,
      runtime: runtimeEnvironmentId ? 'remote' : 'local',
      sessionId: scopeKey,
      runtimeEnvironmentId,
      // A paired server holds no session for this prompt to upload a file into yet.
      ...(runtimeEnvironmentId ? { sessionPending: true } : {})
    }),
    [
      entry.defaultSurface,
      onLaunch,
      reportComposerError,
      resolveLaunchSurface,
      runtimeEnvironmentId,
      scopeKey,
      worktreeId
    ]
  )
  const notices = useMemo(
    (): NativeChatComposerNotice[] =>
      composerError ? [{ key: 'composer-error', kind: 'error', ...composerError }] : [],
    [composerError]
  )
  const launchPrompt = useMemo(
    () => ({
      onEmptySubmit: (intent?: NativeChatComposerSendIntent) => {
        const surface = resolveLaunchSurface(intent)
        if (surface === null) {
          return
        }
        const submitted = readNativeChatComposerDraft(scopeKey)
        if (onLaunch('', surface) !== false) {
          clearNativeChatComposerDraftIfUnchanged(scopeKey, submitted)
        }
      },
      placeholder: getNativeChatAgentProfile(entry.agent)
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
    }),
    [entry.agent, entry.label, onLaunch, resolveLaunchSurface, scopeKey, t]
  )
  return (
    <NativeChatComposer
      ref={composerRef}
      terminalTabId={scopeKey}
      paneKey={scopeKey}
      draftScopeKey={scopeKey}
      targetPtyId={null}
      agent={entry.agent}
      canSend={!disabled}
      structuredTransport={transport}
      notices={notices}
      launchPrompt={launchPrompt}
    />
  )
}
