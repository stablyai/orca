import { openDesktopStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import {
  openNativeChatFindAtMessage,
  openTerminalChatFindAtMessage
} from '@/components/native-chat/viewport/find/native-chat-open-find'
import type { NativeChatOpenFind } from '@/components/native-chat/viewport/find/native-chat-open-find'
import { splitAiVaultSearchQuery } from '../../../../../../shared/ai-vault/search/ai-vault-search-query-operators'
import type { AiVaultSearchHit } from '../../../../../../shared/ai-vault/search/ai-vault-search-types'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useRef } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultOriginalPaneTarget } from '../session-actions/ai-vault-original-pane'
import { useAppStore } from '@/store'
import { resolvePaneAgentSessionId } from '@/lib/agent-session/identity/pane-agent-session-id'
import { selectUnifiedTerminalTabFields } from '@/components/terminal-pane/controller/tab-state/terminal-unified-tab-lookup'

export function aiVaultSearchFindRequest(
  hit: AiVaultSearchHit,
  query: string
): NativeChatOpenFind | null {
  const evidence = hit.evidence
  if (!evidence || evidence.messageAnchor === undefined) {
    return null
  }
  const plain = evidence.snippet.replace(/\[\[|\]\]/g, '')
  const phrase = splitAiVaultSearchQuery(query).terms.join(' ')
  const at = phrase ? plain.toLocaleLowerCase().indexOf(phrase.toLocaleLowerCase()) : -1
  const longest = Array.from(evidence.snippet.matchAll(/\[\[([^\]]+)\]\]/g)).reduce(
    (word, match) => (match[1]!.length > word.length ? match[1]! : word),
    ''
  )
  const text = at >= 0 ? plain.slice(at, at + phrase.length) : longest || phrase
  return text
    ? { query: text, messageAnchor: evidence.messageAnchor, sourceSessionId: hit.sessionId }
    : null
}

export async function openAiVaultSearchMatch(
  hit: AiVaultSearchHit,
  request: NativeChatOpenFind
): Promise<void> {
  if (!hit.structuredSession) {
    return
  }
  const owner = parseExecutionHostId(hit.executionHostId)
  const target =
    owner?.kind === 'runtime'
      ? { kind: 'environment' as const, environmentId: owner.environmentId }
      : undefined
  const opened = await openDesktopStructuredSession(
    { kind: 'history', structuredSession: hit.structuredSession, agent: hit.agent },
    { target, retry: () => openAiVaultSearchMatch(hit, request) }
  )
  if (opened.kind === 'opened') {
    openNativeChatFindAtMessage(
      { tabId: opened.tab.id, worktreeId: opened.target.worktreeId },
      request
    )
  }
}

export function useAiVaultSearchMatchPicker({
  enabled,
  searchHits,
  query,
  getOriginalPaneTarget,
  jumpToOriginalPane
}: {
  enabled: boolean
  searchHits: ReadonlyMap<string, AiVaultSearchHit> | undefined
  query: string
  getOriginalPaneTarget: (session: AiVaultSession) => AiVaultOriginalPaneTarget | null
  jumpToOriginalPane: (session: AiVaultSession) => void | Promise<boolean>
}): (session: AiVaultSession) => boolean {
  const opening = useRef(false)
  return useLatestHandler((session: AiVaultSession): boolean => {
    const hit = enabled ? searchHits?.get(session.id) : undefined
    const request = hit ? aiVaultSearchFindRequest(hit, query) : null
    if (!hit || !request) {
      return false
    }
    const pane = hit.structuredSession ? null : getOriginalPaneTarget(session)
    if (!hit.structuredSession && (!pane || !isNativeChatPane(pane, hit.sessionId))) {
      return false
    }
    if (!opening.current) {
      opening.current = true
      const release = () => {
        opening.current = false
      }
      const task = pane
        ? Promise.resolve(jumpToOriginalPane(session)).then((opened) => {
            if (opened !== false && isNativeChatPane(pane, hit.sessionId)) {
              openTerminalChatFindAtMessage(pane.paneKey, request)
            }
          })
        : openAiVaultSearchMatch(hit, request)
      void task.then(release, release)
    }
    return true
  })
}

function isNativeChatPane(pane: AiVaultOriginalPaneTarget, sessionId: string): boolean {
  const state = useAppStore.getState()
  return (
    resolvePaneAgentSessionId(state, pane.paneKey) === sessionId &&
    state.terminalLayoutsByTabId[pane.tabId]?.chatLeafId === pane.leafId &&
    selectUnifiedTerminalTabFields(state.unifiedTabsByWorktree, pane.worktreeId, pane.tabId)
      .isChatViewMode
  )
}
