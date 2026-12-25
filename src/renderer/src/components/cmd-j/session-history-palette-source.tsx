import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { AgentSessionHistoryIcon } from '@/components/right-sidebar/activity-bar/agent-session-history-icon'
import { openAgentSessionHistorySearch } from '@/components/right-sidebar/ai-vault/panel/agent-session-history-modal'
import type { PaletteExtraSource } from './palette-extra-results'

/** An unranked last row; only selecting it opens history and starts a search. */
export function useSessionHistoryPaletteSource({
  query,
  visible
}: {
  query: string
  visible: boolean
}): PaletteExtraSource | null {
  const t = useTranslate()
  const search = query.trim()
  return useMemo(() => {
    if (!visible || !search) {
      return null
    }
    return {
      id: 'session-history',
      sectionLabel: (translate) =>
        translate(
          'auto.components.right.sidebar.AiVaultPanel.sessionHistory',
          'Agent Session History'
        ),
      emptyQueryCap: 0,
      typedPlacement: 'last',
      leadsOnTie: false,
      results: [
        {
          id: 'search-session-history',
          title: t(
            'worktreeJumpPalette.searchSessionHistory',
            'Search Session History for “{{query}}”',
            { query: search }
          ),
          titleRanges: [],
          rank: null,
          qualityClass: null,
          lastActiveAt: null,
          order: 0,
          leading: <AgentSessionHistoryIcon />,
          onSelect: (previousFocus) => openAgentSessionHistorySearch(search, previousFocus ?? null)
        }
      ]
    }
  }, [search, t, visible])
}
