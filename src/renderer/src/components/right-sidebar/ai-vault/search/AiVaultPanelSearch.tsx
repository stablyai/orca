import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { resolveAiVaultSearchSettings } from '#shared/ai-vault/search/ai-vault-search-settings'
import type {
  AiVaultSearchHostOutcome,
  AiVaultSearchResponse
} from '#shared/ai-vault/search/ai-vault-search-types'
import { canonicalExecutionHostId } from '#shared/execution-host/execution-host'
import { getTranslatedExecutionHostLabel } from '../../../../runtime/hosts/display/execution-host-label'
import { aiVaultHostScopeLabel, type AiVaultHostScopeOption } from '../scope/ai-vault-host-scope'
import type { useAiVaultPanelSearch } from './use-ai-vault-search'

type UnavailableReason = Extract<AiVaultSearchResponse, { kind: 'unavailable' }>['reason']

// Keep reasons short to match adjacent host labels; null means the host answered.
function hostSkipReason(
  outcome: AiVaultSearchHostOutcome['outcome'],
  t: Translate = translate
): string | null {
  switch (outcome) {
    case 'searched':
      return null
    case 'stale':
      return t('sessionSearch.panel.hostSkipReason.indexChanged', 'index changed')
    case 'disabled':
      return t('sessionSearch.panel.hostSkipReason.searchOff', 'search off')
    case 'not-ready':
      return t('sessionSearch.panel.hostSkipReason.notReady', 'not ready')
    case 'no-service':
      return t('sessionSearch.panel.hostSkipReason.unavailable', 'unavailable')
    case 'unreachable':
      return t('sessionSearch.panel.hostSkipReason.unreachable', 'unreachable')
    case 'scope-unknown':
      return t('sessionSearch.panel.hostSkipReason.scopeNotFound', 'scope not found there')
    case 'unsupported-agent':
      return t('sessionSearch.panel.hostSkipReason.agentNotSupported', 'agent not supported')
  }
}

// Neither reached the scope, so neither is evidence that some computer did.
const UNSETTLED_SCOPE_OUTCOMES = new Set<AiVaultSearchHostOutcome['outcome']>([
  'scope-unknown',
  'unreachable'
])

// Name hosts lacking the project only when that explains otherwise empty results.
function describeSkippedHosts(
  hosts: readonly AiVaultSearchHostOutcome[],
  hostOptions: readonly AiVaultHostScopeOption[],
  t: Translate
): string | null {
  if (hosts.every((entry) => entry.outcome === 'searched')) {
    return null
  }
  const anyResolved = hosts.some((entry) => !UNSETTLED_SCOPE_OUTCOMES.has(entry.outcome))
  const options = new Map(hostOptions.map((option) => [option.id, option]))
  const skipped = hosts.flatMap((entry) => {
    if (entry.outcome === 'scope-unknown' && anyResolved) {
      return []
    }
    const reason = hostSkipReason(entry.outcome, t)
    if (!reason) {
      return []
    }
    const id = canonicalExecutionHostId(entry.executionHostId)
    const option = id && options.get(id)
    const label = option ? aiVaultHostScopeLabel(option, t) : getTranslatedExecutionHostLabel(id, t)
    return [`${label} (${reason})`]
  })
  return skipped.length > 0
    ? t('sessionSearch.panel.hostsSkipped', 'Not searched: {{value0}}', {
        value0: skipped.join(' · ')
      })
    : null
}

const UNAVAILABLE_MESSAGES: Record<UnavailableReason, (t: Translate) => string> = {
  disabled: (t) =>
    t(
      'sessionSearch.panel.remoteDisabled',
      'Search is disabled on this computer. Enable transcript indexing on that computer to search its sessions.'
    ),
  'not-ready': (t) =>
    t('sessionSearch.panel.notReady', 'The search index is not ready yet. Try again shortly.'),
  'no-service': (t) =>
    t(
      'sessionSearch.panel.noService',
      'Search is unavailable on this computer. It may need an Orca update or a runtime with search support.'
    ),
  'unsupported-agent': (t) =>
    t(
      'sessionSearch.panel.unsupportedAgent',
      'This computer does not support history search for the selected agent. Update Orca on that computer or select another agent.'
    ),
  'scope-unknown': (t) =>
    t(
      'sessionSearch.panel.scopeUnknown',
      'This computer does not have this workspace or project. Switch the scope to All to search everything on it.'
    )
}

function useRestoreTryAgainFocus(
  canRetry: boolean,
  returnFocusRef?: RefObject<HTMLElement | null>
) {
  const focusedRef = useRef(false)
  useLayoutEffect(() => {
    if (canRetry) {
      return
    }
    const wasFocused = focusedRef.current
    focusedRef.current = false
    if (
      wasFocused &&
      (document.activeElement === null || document.activeElement === document.body)
    ) {
      returnFocusRef?.current?.focus()
    }
  }, [canRetry, returnFocusRef])
  return {
    onFocus: () => {
      focusedRef.current = true
    },
    onBlur: () => {
      focusedRef.current = false
    }
  }
}

function resolveSearchBaseMessage(
  search: ReturnType<typeof useAiVaultPanelSearch>,
  unavailable: UnavailableReason | null,
  cursorReset: boolean,
  noAgents: boolean,
  listed: boolean,
  t: Translate
): string | null {
  const { needsLocalConsent, response, error } = search
  if (needsLocalConsent) {
    return t(
      'sessionSearch.panel.consentTranscriptIndex',
      'Search matches session details and message previews. To search full conversations, enable full-text search (indexes local transcripts, unredacted). Paired devices can search them too.'
    )
  }
  if (noAgents) {
    return t('auto.components.right.sidebar.AiVaultPanel.noAgentsSelected', 'No agents selected')
  }
  if (search.titleOnly) {
    return t(
      'sessionSearch.panel.titleOnly',
      'Full-text search is off on this computer, so only session titles are matched.'
    )
  }
  if (unavailable) {
    return UNAVAILABLE_MESSAGES[unavailable](t)
  }
  if (error) {
    return t(
      'sessionSearch.panel.failed',
      'Could not search this computer. Check its connection and try again.'
    )
  }
  if (cursorReset) {
    return t(
      'sessionSearch.panel.changed',
      'The index changed while searching. Search again for current results.'
    )
  }
  if (
    response?.kind === 'results' &&
    (response.truncated.candidates || response.truncated.query || response.truncated.snippets > 0)
  ) {
    return t(
      'sessionSearch.panel.truncated',
      'Some results or matching text were limited. Narrow your search for more precise results.'
    )
  }
  if (listed && ((search.hits.length === 0 && search.replyEmpty) || search.replyHasNoText)) {
    // Listed rows without hits are local title matches; the notice holds while the next query is pending.
    return t(
      'sessionSearch.panel.titleMatchesOnly',
      'No full-text matches. Showing sessions whose title or details match.'
    )
  }
  return null
}

function resolveSearchNotice({
  search,
  hostOptions,
  noAgents,
  listed,
  saveError,
  t
}: {
  search: ReturnType<typeof useAiVaultPanelSearch>
  hostOptions: readonly AiVaultHostScopeOption[]
  noAgents: boolean
  listed: boolean
  saveError: boolean
  t: Translate
}) {
  const { needsLocalConsent, response, error, catchingUp, refreshing } = search
  const unavailable = response?.kind === 'unavailable' ? response.reason : null
  const cursorReset = response?.kind === 'stale-cursor' || response?.kind === 'malformed-cursor'
  const showCatchingUp =
    catchingUp &&
    !needsLocalConsent &&
    !noAgents &&
    !search.titleOnly &&
    !unavailable &&
    !error &&
    !cursorReset
  const refreshingCopy = refreshing
    ? t('sessionSearch.panel.refreshing', 'Checking for recent changes…')
    : null
  const baseMessage = resolveSearchBaseMessage(
    search,
    unavailable,
    cursorReset,
    noAgents,
    listed,
    t
  )
  const message =
    baseMessage ??
    (!listed && !showCatchingUp
      ? refreshing
        ? refreshingCopy
        : response?.kind === 'results'
          ? t('sessionSearch.panel.noMatchesToShow', 'No matching sessions to show.')
          : null
      : null)
  const catchingUpMessage = showCatchingUp
    ? t('sessionSearch.panel.catchingUp', 'Recent changes may not appear yet.')
    : null
  const skippedHosts =
    response?.kind === 'results' && response.hosts
      ? describeSkippedHosts(response.hosts, hostOptions, t)
      : null
  const canRetry =
    !needsLocalConsent &&
    !noAgents &&
    (showCatchingUp || error || Boolean(unavailable) || cursorReset)
  const enableFailed =
    needsLocalConsent && saveError
      ? t('sessionSearch.panel.enableFailed', 'Could not enable search. Try again.')
      : null
  const liveRefresh = refreshingCopy !== message ? refreshingCopy : null
  const liveParts = needsLocalConsent
    ? [enableFailed]
    : [skippedHosts, message, catchingUpMessage, liveRefresh]
  return {
    message,
    catchingUpMessage,
    skippedHosts,
    canRetry,
    liveStatus: liveParts.filter(Boolean).join(' ')
  }
}

export function AiVaultPanelSearch({
  search,
  hostOptions,
  noAgents,
  listed,
  listIncomplete,
  returnFocusRef,
  children
}: {
  search: ReturnType<typeof useAiVaultPanelSearch>
  hostOptions: readonly AiVaultHostScopeOption[]
  noAgents: boolean
  listed: boolean
  /** Only listed sessions are matched, and the list is still refreshing. */
  listIncomplete: boolean
  returnFocusRef?: RefObject<HTMLElement | null>
  children: ReactNode
}) {
  const t = useTranslate()
  const { needsLocalConsent, response, loading, retry: onRetry } = search
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState(false)
  async function enable() {
    setSaving(true)
    setSaveError(false)
    try {
      const store = useAppStore.getState()
      await store.updateSettingsOrThrow({
        aiVaultSearch: { ...resolveAiVaultSearchSettings(store.settings), enabled: true }
      })
      store.markFeatureTipsSeen(['agent-session-search'])
      onRetry()
    } catch {
      setSaveError(true)
    } finally {
      setSaving(false)
    }
  }
  const notice = search.hasQuery
    ? resolveSearchNotice({ search, hostOptions, noAgents, listed, saveError, t })
    : null
  const canRetry = Boolean(notice?.canRetry)
  const tryAgainFocus = useRestoreTryAgainFocus(canRetry, returnFocusRef)
  // The consent card is an offer above the legacy title filter's own results, not a wall.
  return (
    <>
      <div role="status" aria-live="polite" className="sr-only">
        {notice?.liveStatus ?? ''}
      </div>
      {notice && (notice.skippedHosts || notice.message || notice.catchingUpMessage) && (
        <div className="space-y-2 border-b border-sidebar-border px-3 py-3 text-xs text-muted-foreground">
          {notice.skippedHosts && <p className="wrap-anywhere">{notice.skippedHosts}</p>}
          {notice.message && <p>{notice.message}</p>}
          {notice.catchingUpMessage && <p>{notice.catchingUpMessage}</p>}
          {needsLocalConsent ? (
            <>
              {saveError && (
                <p className="text-destructive">
                  {t('sessionSearch.panel.enableFailed', 'Could not enable search. Try again.')}
                </p>
              )}
              <Button size="xs" disabled={saving} onClick={() => void enable()}>
                {t('sessionSearch.panel.enable', 'Enable')}
              </Button>
            </>
          ) : canRetry ? (
            <Button
              size="xs"
              variant="outline"
              className="aria-disabled:cursor-default"
              aria-disabled={loading || undefined}
              aria-busy={loading || undefined}
              onClick={() => {
                if (!loading) {
                  const retry = search.catchingUp ? search.refresh : onRetry
                  retry()
                }
              }}
              {...tryAgainFocus}
            >
              {t('sessionSearch.panel.retry', 'Try again')}
            </Button>
          ) : null}
        </div>
      )}
      {/* Its own live region, so a refresh doesn't re-announce the notice above. */}
      {notice && (
        <div role="status" className="text-xs text-muted-foreground">
          {listIncomplete && !noAgents && (
            <p className="px-3 py-2">
              {t(
                'sessionSearch.panel.listIncomplete',
                'Session list loading; results may be incomplete.'
              )}
            </p>
          )}
        </div>
      )}
      {children}
      {notice && response?.kind === 'results' && response.page.hasMore && (
        <div className="border-t border-sidebar-border p-2">
          <Button
            className="w-full"
            variant="ghost"
            size="xs"
            disabled={loading}
            onClick={search.loadMore}
          >
            {t('sessionSearch.panel.loadMore', 'Load more matches')}
          </Button>
        </div>
      )}
    </>
  )
}
