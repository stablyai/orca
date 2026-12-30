import { useCallback } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { findNativeChatTabOwnerWorktreeId } from '@/lib/agent-session/tab-identity/native-chat-tab-owner'
import { useAppStore } from '@/store/index'
import type { NativeChatPickerItem } from '#shared/native-chat/input/composer/native-chat-picker-items'
import {
  findNativeChatPickerUseRow,
  leadingNativeChatPickerToken,
  takeCountedNativeChatToken,
  type NativeChatPickerCatalog,
  type NativeChatPickerUseSource
} from '#shared/native-chat/input/composer/native-chat-picker-use-lookup'
import { nativeChatPickerUseTarget } from '#shared/native-chat/input/composer/native-chat-picker-uses'
import { nativeChatPickerTopLimit } from '#shared/native-chat/settings/native-chat-appearance-settings'
import type { DiscoveredSkill } from '#shared/skills/discovery/skills'
import type { NativeChatSendHandle } from '../../session/terminal/send/native-chat-runtime-send'
import { isUnsentSlashSend } from '../submit/recover-unsent-slash-draft'
import {
  nativeChatPickerUsesComputer,
  recordNativeChatPickerUse
} from './native-chat-picker-uses-client'
import {
  resolveNativeChatSkillDiscoveryContext,
  selectNativeChatSkillStateInputs,
  type NativeChatSkillDiscoveryContext
} from './native-chat-skill-discovery-context'

/** A use read before its action runs; exactly one call follows, once the outcome is known. */
export type NativeChatPickerUseCapture = { record: () => void; refuse: () => void }

export type NativeChatPickerUseRecording = {
  capturePick: (item: NativeChatPickerItem) => NativeChatPickerUseCapture
  /** Counts the `/name` or `$name` a sent draft starts with, unless it is already counted. */
  captureTypedUse: (draft: string) => NativeChatPickerUseCapture
}

export const NO_NATIVE_CHAT_PICKER_USE: NativeChatPickerUseCapture = {
  record: () => {},
  refuse: () => {}
}

/** Counts uses for the `/` menu's Top section, only while it is on. */
export function useNativeChatPickerUseRecording(
  args: NativeChatPickerCatalog & {
    terminalTabId: string
    launchWorktreeId: string | undefined
    launchHostId: ExecutionHostId | undefined
    launchRepoId: string | undefined
    draftScopeKey: string
    resolveSkills: (
      context: NativeChatSkillDiscoveryContext | null
    ) => Promise<readonly DiscoveredSkill[]>
  }
): NativeChatPickerUseRecording {
  const {
    agent,
    agentCommands,
    sessionSkills,
    acceptsCommandText,
    terminalTabId,
    launchWorktreeId,
    launchHostId,
    launchRepoId,
    draftScopeKey,
    resolveSkills
  } = args
  const capture = useCallback(
    (source: NativeChatPickerUseSource): NativeChatPickerUseCapture => {
      const state = useAppStore.getState()
      if (nativeChatPickerTopLimit(state.settings) === 0) {
        return NO_NATIVE_CHAT_PICKER_USE
      }
      const catalog = { agent, agentCommands, sessionSkills, acceptsCommandText }
      const workspaceId =
        launchWorktreeId ??
        findNativeChatTabOwnerWorktreeId(state, terminalTabId) ??
        launchRepoId ??
        null
      const context = resolveNativeChatSkillDiscoveryContext(
        selectNativeChatSkillStateInputs(state),
        terminalTabId,
        launchWorktreeId,
        { hostId: launchHostId, repoId: launchRepoId }
      )
      const computer = nativeChatPickerUsesComputer()
      const record = async (): Promise<void> => {
        const unscanned = findNativeChatPickerUseRow(catalog, [], source)
        const row =
          unscanned?.kind === 'command' && unscanned.orcaOwned
            ? unscanned
            : findNativeChatPickerUseRow(catalog, await resolveSkills(context), source)
        if (row) {
          await recordNativeChatPickerUse(nativeChatPickerUseTarget(row, workspaceId), computer)
        }
      }
      return { record: () => void record(), refuse: () => {} }
    },
    [
      agent,
      agentCommands,
      acceptsCommandText,
      launchHostId,
      launchRepoId,
      launchWorktreeId,
      resolveSkills,
      sessionSkills,
      terminalTabId
    ]
  )
  const capturePick = useCallback((item: NativeChatPickerItem) => capture({ item }), [capture])
  const captureTypedUse = useCallback(
    (draft: string): NativeChatPickerUseCapture => {
      const typedToken = leadingNativeChatPickerToken(draft)
      if (!typedToken) {
        return NO_NATIVE_CHAT_PICKER_USE
      }
      const putBack = takeCountedNativeChatToken(draftScopeKey, typedToken)
      return putBack ? { record: () => {}, refuse: putBack } : capture({ typedToken })
    },
    [capture, draftScopeKey]
  )
  return { capturePick, captureTypedUse }
}

/** A terminal send is refused only when nothing reached the agent. A slash send passes `writeRefused`:
 * its text returns to the box, so sending it again must be the one use. */
export function settleNativeChatPickerUse(
  use: NativeChatPickerUseCapture,
  delivery: NativeChatSendHandle | null,
  writeRefused?: () => boolean
): void {
  if (!delivery?.outcome) {
    use.record()
    return
  }
  void delivery.outcome.then((outcome) => {
    const unsent = writeRefused
      ? isUnsentSlashSend(outcome, delivery, writeRefused)
      : outcome === 'not-submitted'
    return unsent ? use.refuse() : use.record()
  }, use.refuse)
}
