import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { AgentLaunchSetupPanel } from '../../../../agent/AgentLaunchSetupPanel'
import type { AgentLaunchSetupSearch } from '../../../../agent/agent-picker-search-rows'
import { useAgentPickerSetup } from '../../../../agent/agent-launch-picker-drafts'
import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import type {
  AgentPickerDraft,
  AgentPickerDraftOwner,
  AgentPickerEntry
} from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentPickerEffectiveChoices } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-effective-choices'
import {
  harnessDraftEditCommit,
  liveHarnessDraftDrift,
  stagedDraftForEntry,
  switchOptionsFromChoices,
  type LiveHarnessModelPane
} from './native-chat-harness-switcher-options'

/**
 * One agent's models in the switcher, for every agent including the live one, so a switch never
 * swaps list components. Keyed by agent: it stays mounted from browse through switch to live.
 */
export function NativeChatHarnessAgentModelPane({
  entry,
  draftScope,
  staged,
  live,
  frame,
  search,
  onSearchQueryChange,
  searchSlot,
  onCommit,
  onClose,
  autoFocusSearch = true
}: {
  /** False while a slash command's option takes focus instead. */
  autoFocusSearch?: boolean
  entry: AgentPickerEntry
  draftScope: AgentPickerDraftOwner
  /** This agent's staged pick as switch options, so a reopened pane edits it rather than defaults. */
  staged: Readonly<Record<string, string>> | undefined
  /** The live session's current choices and how to change them, when this is the active agent. */
  live?: LiveHarnessModelPane
  frame: (pane: ReactNode) => ReactNode
  search?: AgentLaunchSetupSearch
  onSearchQueryChange?: (query: string) => void
  searchSlot?: HTMLElement | null
  /** Resolves false when the pick is refused; the picker then stays open. */
  onCommit: (
    agent: TuiAgent,
    options: Record<string, string> | undefined,
    modelLabel?: string
  ) => Promise<boolean>
  onClose: () => void
}): ReactNode {
  const t = useTranslate()
  const stagedSeed = useMemo(() => stagedDraftForEntry(entry, staged), [entry, staged])
  const seed = live?.draft ?? stagedSeed
  // Renders from the seed before its draft record exists, so a switch lands in one commit.
  const setup = useAgentPickerSetup({
    entry,
    initial: seed,
    seed,
    surface: 'chat',
    draftScope,
    mode: 'select',
    open: true
  })
  // The host owns a live session's values (pending picks included), so a refused write reverts here.
  const liveDrift = live ? liveHarnessDraftDrift(setup.draft, live.draft) : undefined
  useLayoutEffect(() => {
    if (liveDrift) {
      setup.change(liveDrift)
    }
  })
  const lastCommit = useRef(0)
  // `previous`: the pane's draft before this edit, restored when the pick is refused.
  const commitDraft = (
    draft: AgentPickerDraft,
    close: boolean,
    previous?: AgentPickerDraft
  ): void => {
    if (live && !live.settable) {
      if (close) {
        onClose()
      }
      return
    }
    const chatDraft: AgentPickerDraft = { ...draft, surface: 'chat' }
    if (!setup.accept(chatDraft, !close)) {
      return
    }
    if (live) {
      live.apply(chatDraft)
      if (close) {
        onClose()
      }
      return
    }
    const choices = agentPickerEffectiveChoices(entry, chatDraft)
    const model =
      typeof choices.model === 'string' && entry.catalog && 'models' in entry.catalog
        ? entry.catalog.models.find((candidate) => candidate.id === choices.model)
        : undefined
    const commit = ++lastCommit.current
    void onCommit(entry.agent, switchOptionsFromChoices(choices), model?.label).then((ok) => {
      // A refused pick (e.g. the composer draft never loaded) must not leave its row checked.
      if (!ok && previous && lastCommit.current === commit) {
        setup.change(previous)
      }
      if (ok && close) {
        onClose()
      }
    })
  }
  return (
    <AgentLaunchSetupPanel
      entry={entry}
      mode="select"
      draft={setup.draft}
      getDraft={setup.getDraft}
      autoFocus={autoFocusSearch}
      frame={frame}
      search={search}
      searchPlaceholder={t('agentPicker.searchAllModelsAndAgents', 'Search all models and agents')}
      onSearchQueryChange={onSearchQueryChange}
      searchSlot={searchSlot}
      onDraftChange={(next, edit) => {
        if (live && !live.settable) {
          return
        }
        const previous = setup.getDraft()
        setup.change(next)
        const commit = harnessDraftEditCommit(edit)
        if (commit) {
          commitDraft(next, commit.close, previous)
        }
      }}
      onPickModel={(next, close) => {
        if (live && !live.settable) {
          return
        }
        const previous = setup.getDraft()
        setup.change(next)
        commitDraft(next, close, previous)
      }}
      onUse={(next) => {
        commitDraft(next, true)
        return true
      }}
    />
  )
}
