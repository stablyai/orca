import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { resolveAiVaultSearchSettings } from '#shared/ai-vault/search/ai-vault-search-settings'
import type { AiVaultSearchHostOutcome } from '#shared/ai-vault/search/ai-vault-search-types'
import { canonicalExecutionHostId } from '#shared/execution-host/execution-host'
import { getTranslatedExecutionHostLabel } from '../../../../runtime/hosts/display/execution-host-label'
import { aiVaultHostScopeLabel, type AiVaultHostScopeOption } from '../scope/ai-vault-host-scope'
import type { useAiVaultPanelSearch } from './use-ai-vault-search'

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

const TRY_AGAIN_BUTTON_CLASS =
  'aria-disabled:cursor-default aria-disabled:hover:border-border aria-disabled:hover:bg-background aria-disabled:hover:text-foreground dark:aria-disabled:hover:border-input dark:aria-disabled:hover:bg-input/30'

function useRestoreTryAgainFocus(
  canRetry: boolean,
  returnFocusRef?: RefObject<HTMLElement | null>
) {
  const focusedRef = useRef(false)
  useLayoutEffect(() => {
    if (
      !canRetry &&
      focusedRef.current &&
      (document.activeElement === null || document.activeElement === document.body)
    ) {
      focusedRef.current = false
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

function resolveSearchNotice(
  search: ReturnType<typeof useAiVaultPanelSearch>,
  hostOptions: readonly AiVaultHostScopeOption[],
  state: { noAgents: boolean; listed: boolean; message: string | null; saveError: boolean },
  t: Translate
) {
  const { needsLocalConsent, response, error, catchingUp, refreshing } = search
  const unavailable = response?.kind === 'unavailable' ? response.reason : null
  const cursorReset = response?.kind === 'stale-cursor' || response?.kind === 'malformed-cursor'
  const showCatchingUp =
    catchingUp &&
    !needsLocalConsent &&
    !state.noAgents &&
    !search.titleOnly &&
    !unavailable &&
    !error &&
    !cursorReset
  const refreshingCopy = refreshing
    ? t('sessionSearch.panel.refreshing', 'Checking for recent changes…')
    : null
  const message =
    state.message ??
    (!state.listed && !showCatchingUp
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
    !state.noAgents &&
    (showCatchingUp || error || Boolean(unavailable) || cursorReset)
  const enableFailed =
    needsLocalConsent && state.saveError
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
  const { needsLocalConsent, response, error, loading, retry: onRetry } = search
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
  const unavailable = response?.kind === 'unavailable' ? response.reason : null
  let message: string | null = null
  if (needsLocalConsent) {
    message = t(
      'sessionSearch.panel.consentTranscriptIndex',
      'Search matches session details and message previews. To search full conversations, enable full-text search (indexes local transcripts, unredacted). Paired devices can search them too.'
    )
  } else if (noAgents) {
    message = t('auto.components.right.sidebar.AiVaultPanel.noAgentsSelected', 'No agents selected')
  } else if (search.titleOnly) {
    message = t(
      'sessionSearch.panel.titleOnly',
      'Full-text search is off on this computer, so only session titles are matched.'
    )
  } else if (unavailable === 'disabled') {
    message = t(
      'sessionSearch.panel.remoteDisabled',
      'Search is disabled on this computer. Enable transcript indexing on that computer to search its sessions.'
    )
  } else if (unavailable === 'not-ready') {
    message = t(
      'sessionSearch.panel.notReady',
      'The search index is not ready yet. Try again shortly.'
    )
  } else if (unavailable === 'no-service') {
    message = t(
      'sessionSearch.panel.noService',
      'Search is unavailable on this computer. It may need an Orca update or a runtime with search support.'
    )
  } else if (unavailable === 'unsupported-agent') {
    message = t(
      'sessionSearch.panel.unsupportedAgent',
      'This computer does not support history search for the selected agent. Update Orca on that computer or select another agent.'
    )
  } else if (unavailable === 'scope-unknown') {
    message = t(
      'sessionSearch.panel.scopeUnknown',
      'This computer does not have this workspace or project. Switch the scope to All to search everything on it.'
    )
  } else if (error) {
    message = t(
      'sessionSearch.panel.failed',
      'Could not search this computer. Check its connection and try again.'
    )
  } else if (response?.kind === 'stale-cursor' || response?.kind === 'malformed-cursor') {
    message = t(
      'sessionSearch.panel.changed',
      'The index changed while searching. Search again for current results.'
    )
  } else if (
    response?.kind === 'results' &&
    (response.truncated.candidates || response.truncated.query || response.truncated.snippets > 0)
  ) {
    message = t(
      'sessionSearch.panel.truncated',
      'Some results or matching text were limited. Narrow your search for more precise results.'
    )
  }
  if (
    !message &&
    listed &&
    ((search.hits.length === 0 && search.replyEmpty) || search.replyHasNoText)
  ) {
    // Listed rows without hits are local title matches; the notice holds while the next query is pending.
    message = t(
      'sessionSearch.panel.titleMatchesOnly',
      'No full-text matches. Showing sessions whose title or details match.'
    )
  }
  const notice = search.hasQuery
    ? resolveSearchNotice(search, hostOptions, { noAgents, listed, message, saveError }, t)
    : null
  const canRetry = Boolean(notice?.canRetry)
  const tryAgainFocus = useRestoreTryAgainFocus(canRetry, returnFocusRef)
  // The consent card is an offer above the legacy title filter's own results, not a wall.
  if (!notice) {
    return children
  }
  return (
    <>
      <div role="status" aria-live="polite" className="sr-only">
        {notice.liveStatus}
      </div>
      {(notice.skippedHosts || notice.message || notice.catchingUpMessage) && (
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
              className={TRY_AGAIN_BUTTON_CLASS}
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
      {children}
      {response?.kind === 'results' && response.page.hasMore && (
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
