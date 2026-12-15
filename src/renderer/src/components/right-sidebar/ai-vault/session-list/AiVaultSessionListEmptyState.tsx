import { useTranslate } from '@/i18n/use-translate'
import { EmptyState, SessionLoadingState } from './AiVaultSessionListStates'

export function AiVaultSessionListEmptyState({
  loading,
  sessionsCount,
  scopePending,
  filteredSessionsCount,
  noAgentsSelected,
  scanProgressShown,
  hasError
}: {
  loading: boolean
  sessionsCount: number
  scopePending: boolean
  filteredSessionsCount: number
  noAgentsSelected: boolean
  scanProgressShown: boolean
  hasError: boolean
}) {
  const t = useTranslate()
  return (
    <>
      {(loading && sessionsCount === 0) ||
      (scopePending && filteredSessionsCount === 0 && !noAgentsSelected) ? (
        <SessionLoadingState showLabel={!scanProgressShown} />
      ) : null}

      {!loading && sessionsCount === 0 && !hasError ? (
        <EmptyState
          title={t(
            'auto.components.right.sidebar.AiVaultPanel.noAgentSessionsFound',
            'No agent sessions found'
          )}
        />
      ) : null}

      {sessionsCount > 0 && filteredSessionsCount === 0 && (!scopePending || noAgentsSelected) ? (
        <EmptyState
          title={
            noAgentsSelected
              ? t(
                  'auto.components.right.sidebar.AiVaultPanel.noAgentsSelected',
                  'No agents selected'
                )
              : t(
                  'auto.components.right.sidebar.AiVaultPanel.noSessionsMatchFilters',
                  'No sessions match the current filters'
                )
          }
        />
      ) : null}
    </>
  )
}
