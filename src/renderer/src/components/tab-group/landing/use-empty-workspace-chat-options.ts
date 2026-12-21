import { useCallback, useLayoutEffect, useMemo, useState } from 'react'
import { useAgentMenuObservation } from '@/components/agent/launch-menu/use-new-tab-agent-menu-rows'
import type { NativeChatComposerDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-storage'
import { readNativeChatComposerDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-store'
import {
  currentDraftScope,
  nativeChatLaunchPromptDraftScopeKey
} from '@/components/native-chat/drafts/native-chat-launch-draft-source'
import { useChatLaunchOptions } from '@/components/native-chat/session/options/structured/use-chat-launch-options'
import type { NativeChatHarnessSwitchControl } from '@/components/native-chat/session/options/structured/use-native-chat-harness-switch'
import { useAgentDetectionTargetForWorktree } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { listAgentMenuRows } from '../../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import { agentMenuRowSupportsChat } from '../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import {
  structuredLaunchRequestedOptions,
  structuredLaunchSeedOptions
} from '../../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'

type ChatPick = {
  contextKey: string
  agent: TuiAgent
  options?: Readonly<Record<string, string>>
}

// The landing unmounts on navigation. A cleared or replaced draft must not inherit its pick.
const draftPicks = new WeakMap<NativeChatComposerDraft, ChatPick>()

export function useEmptyWorkspaceChatOptions(worktreeId: string) {
  const detectionTarget = useAgentDetectionTargetForWorktree(worktreeId)
  const { model, contextKey } = useAgentMenuObservation(worktreeId, false, detectionTarget)
  const [pick, setPick] = useState<ChatPick>()
  const selection = pick?.contextKey === contextKey ? pick : undefined
  const ready = model.state === 'settled' ? model : undefined
  const rows = listAgentMenuRows(ready?.rows ?? []).filter(
    (row) => agentMenuRowSupportsChat(row) && !(row.kind === 'chat' && row.setup)
  )
  const preferred = selection?.agent ?? ready?.defaultTuiAgent
  const row =
    rows.find((candidate) => candidate.agent === preferred) ?? (selection ? undefined : rows[0])
  const agent = row?.agent ?? null
  const executionHostId = row?.executionHostId
  const scope = currentDraftScope(
    nativeChatLaunchPromptDraftScopeKey(worktreeId, 'empty-workspace', executionHostId)
  )
  // A settings or inventory refresh must not redirect an open draft to a different agent.
  if (!selection && agent) {
    const saved = draftPicks.get(readNativeChatComposerDraft(scope))
    setPick(
      saved?.contextKey === contextKey && rows.some((candidate) => candidate.agent === saved.agent)
        ? saved
        : { contextKey, agent }
    )
  }
  useLayoutEffect(() => {
    if (!selection || !executionHostId) {
      return
    }
    return () => {
      const draft = readNativeChatComposerDraft(scope)
      if (draft.text || draft.images.length) {
        draftPicks.set(draft, selection)
      }
    }
  }, [executionHostId, scope, selection])
  const settings = ready?.pickerContext?.settings
  const launchSeed = useMemo(
    () => (agent && settings ? structuredLaunchSeedOptions(settings, agent, 'chat') : undefined),
    [agent, settings]
  )
  const sessionOptions = selection?.agent === agent ? selection.options : undefined
  const onPick = useCallback(
    (id: string, value: string) => {
      if (!agent) {
        return
      }
      setPick((current) => {
        const previous =
          current?.contextKey === contextKey && current.agent === agent
            ? current.options
            : undefined
        return {
          contextKey,
          agent,
          options: structuredLaunchRequestedOptions({
            explicit: previous ?? {},
            held: { [id]: value }
          })
        }
      })
    },
    [agent, contextKey]
  )
  const { target, surface, snapshot } = useChatLaunchOptions({
    scopeKey: contextKey,
    executionHostId,
    worktreeId,
    agent,
    launchSeed,
    explicit: sessionOptions,
    deferCatalog: true,
    onPick
  })
  const harnessSwitch = useMemo<NativeChatHarnessSwitchControl | null>(() => {
    if (!agent || !target) {
      return null
    }
    return {
      activeAgent: agent,
      selectedAgent: agent,
      target,
      worktreeId,
      pendingSwitch: null,
      switching: false,
      switchTo: async (nextAgent, options) => {
        const next = rows.find((candidate) => candidate.agent === nextAgent)
        if (!next) {
          return false
        }
        if (next.agent !== agent) {
          setPick({ contextKey, agent: next.agent, options })
        }
        return true
      }
    }
  }, [agent, contextKey, rows, target, worktreeId])
  return {
    loading: model.state === 'loading',
    scope,
    agent,
    executionHostId,
    sessionOptions,
    surface,
    snapshot,
    harnessSwitch
  }
}
