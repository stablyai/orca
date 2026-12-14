import { nativeChatShowsTurnDiffSummary } from '../../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { useAppStore } from '@/store/index'
import { useNativeChatArtifacts } from './use-native-chat-artifacts'
import { withArtifacts } from '../../../../../../shared/native-chat/tools/native-chat-artifacts'
import { useMemo } from 'react'
import type { NativeChatSubagentRow } from '../../../../../../shared/native-chat/transcript/native-chat-transcript-projection'
import { nativeChatRowsInTranscriptOrder } from '../../subagents/native-chat-subagent-scope'
import {
  nativeChatTurnDiffs,
  type NativeChatTurnDiff
} from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import type { NativeChatTurnRows } from '../../conversation/slots/use-native-chat-turn-membership'
import { createNativeChatFileHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { useNativeChatFileOpen } from '../../links/actions/native-chat-link-click-context'

const NO_TURN_DIFFS: ReadonlyMap<string, NativeChatTurnDiff> = new Map()

/** Count subagent edits in their owning turn; omit totals without a journal or for partially loaded turns. */
export function useNativeChatTurnDiffs(
  rows: NativeChatTurnRows | null,
  subagentRows: readonly NativeChatSubagentRow[],
  live?: { transcriptKey: string; working: boolean; subagentId: string | null }
): ReadonlyMap<string, NativeChatTurnDiff> {
  const show = useAppStore((state) => nativeChatShowsTurnDiffSummary(state.settings))
  const turns = show ? rows : null
  const artifacts = useNativeChatArtifacts(
    live?.transcriptKey ?? '',
    live?.working ?? false,
    turns?.liveTurnKey,
    !!turns && live?.subagentId === null
  )
  // Edits never live in reply text, so a reply that only streams leaves the totals as they were.
  const messages = turns ? (turns.structureMessages ?? turns.messages) : null
  const turnKeys = turns?.turnKeys
  const partialTurnKey = turns?.partialTurnKey
  const opener = useNativeChatFileOpen()
  // Key a file by the path its row opens, so a relative and an absolute spelling share one row and one deleted state.
  const fileKey = useMemo(() => {
    if (!opener) {
      return undefined
    }
    const resolved = new Map<string, string>()
    return (path: string): string => {
      let key = resolved.get(path)
      if (key === undefined) {
        key = opener.resolvePath(createNativeChatFileHref(path, 'literal')) ?? path
        resolved.set(path, key)
      }
      return key
    }
  }, [opener])
  return useMemo(() => {
    if (!messages || !turnKeys) {
      return NO_TURN_DIFFS
    }
    const merged = nativeChatRowsInTranscriptOrder(messages, turnKeys, subagentRows)
    const result = nativeChatTurnDiffs(
      merged.messages,
      merged.turnKeys,
      undefined,
      partialTurnKey,
      fileKey
    )
    if (artifacts && fileKey) {
      for (const [turn, files] of artifacts) {
        result.set(turn, withArtifacts(result.get(turn), files, fileKey))
      }
    }
    return result
  }, [artifacts, fileKey, messages, partialTurnKey, subagentRows, turnKeys])
}
