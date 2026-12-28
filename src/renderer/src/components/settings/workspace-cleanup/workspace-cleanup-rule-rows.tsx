import { useId, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import {
  WORKSPACE_ARCHIVE_SUPPORTED,
  WORKSPACE_CLEANUP_POLICY_MAX_DAYS,
  WORKSPACE_CLEANUP_POLICY_MIN_DAYS,
  type WorkspaceCleanupInactiveAction,
  type WorkspaceCleanupRules
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { Collapse } from '@/components/ui/collapse'
import { Switch } from '../../ui/switch'
import {
  NumberField,
  SettingsRow,
  SettingsSegmentedControl
} from '../form-controls/SettingsFormControls'
import { SettingsTitleWithBadge } from '../form-controls/SettingsTitleWithBadge'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroupDisclosure } from '../section-layout/SettingsGroupDisclosure'
import { SettingsGroupNestedRows } from '../section-layout/SettingsGroup'
import { matchesSettingsSearch } from '../search/settings-search'
import { getWorkspaceCleanupSettingsSearchParts } from './workspace-cleanup-settings-search'
import type { WorkspaceCleanupRuleKey } from './workspace-cleanup-rule-keys'
import type { WorkspaceCleanupRulePreviewController } from './use-workspace-cleanup-rule-previews'
import {
  WorkspaceCleanupRuleRowCard,
  type WorkspaceCleanupRuleMatches,
  type WorkspaceCleanupWellPinKeep
} from './workspace-cleanup-rule-preview-well'

export type { WorkspaceCleanupRuleMatches }

/**
 * `checking`: turning a rule on, while its preview runs. `enabling`: that preview found nothing new
 * and the save is in flight. `saving`: any other change waiting on its write.
 */
export type WorkspaceCleanupRulePhase = 'checking' | 'enabling' | 'saving'

/** The Workspace Cleanup page's change in flight; a project's custom rules leave it unset. */
export type WorkspaceCleanupRuleOperation = {
  pending: { key: WorkspaceCleanupRuleKey; phase: WorkspaceCleanupRulePhase } | null
  /** A rule whose turn-on check failed and can be tried again. */
  failedKey: WorkspaceCleanupRuleKey | null
  /** The rule whose switch gets focus back when the confirm dialog closes. */
  returnTargetKey: WorkspaceCleanupRuleKey | null
  /** Switches stay focusable while busy; the toggle is dropped instead of natively disabled. */
  busy: boolean
  onRetry: () => void
  switchRef: (key: WorkspaceCleanupRuleKey, element: HTMLButtonElement | null) => void
}

type RuleRowsProps = {
  rules: WorkspaceCleanupRules
  onToggle: (key: WorkspaceCleanupRuleKey) => void
  /** Gets a change as a function so it applies to the rules as they are when it is saved. */
  onChange: (change: (rules: WorkspaceCleanupRules) => WorkspaceCleanupRules) => void
  /** What each rule that is on would remove now; omitted where no preview is read. */
  matches?: Partial<Record<WorkspaceCleanupRuleKey, WorkspaceCleanupRuleMatches>>
  /** Set when the matches of the rules that are on could not be read. */
  matchesError?: { onRetry: () => void }
  /** Preloaded matches for disabled rules (setup dialog: chips load on open and start collapsed). */
  preloadedMatches?: {
    loading: boolean
    failed: boolean
    onRetry: () => void
    byRule: Partial<Record<WorkspaceCleanupRuleKey, WorkspaceCleanupRuleMatches>>
    pinKeepForRule?: (key: WorkspaceCleanupRuleKey) => WorkspaceCleanupWellPinKeep | undefined
  }
  /** On-demand read-only preview for disabled rules; omitted on hosts that cannot preview them. */
  previewRule?: WorkspaceCleanupRulePreviewController
  operation?: WorkspaceCleanupRuleOperation
  /** Lines Advanced rows up with the card's other rows instead of indenting them. */
  flushAdvanced?: boolean
  /** Changes after a change that was not saved, so the Inactive fields show the saved values. */
  inactiveDraftKey?: number
  /** Natively disables every control while a change is in flight. */
  disabled?: boolean
  forceVisible?: boolean
  revealAdvancedForSearch?: boolean
  botRule: 'only' | 'hidden' | 'included'
}

const ADVANCED_RULES: ReadonlySet<WorkspaceCleanupRuleKey> = new Set([
  'automationRuns',
  'orchestrationWorkers'
])

function isAdvancedRule(key: WorkspaceCleanupRuleKey | null): boolean {
  return key !== null && ADVANCED_RULES.has(key)
}

/** The rule switches, shared by the Workspace Cleanup page and a project's custom rules. */
export function WorkspaceCleanupRuleRows({
  rules,
  onToggle,
  onChange,
  matches,
  matchesError,
  preloadedMatches,
  previewRule,
  operation,
  flushAdvanced = false,
  inactiveDraftKey,
  disabled = false,
  forceVisible = false,
  revealAdvancedForSearch = true,
  botRule
}: RuleRowsProps): React.JSX.Element {
  const t = useTranslate()
  const idPrefix = useId()
  const query = useAppStateValue((state) => state.settingsSearchQuery)
  const search = getWorkspaceCleanupSettingsSearchParts()
  const advancedMatches =
    revealAdvancedForSearch &&
    query.trim() !== '' &&
    matchesSettingsSearch(query, [search.automationRuns, search.orchestrationWorkers])

  // Advanced opens for a rule being changed and stays open once the change settles, so the switch
  // that gets focus back is visible; only the user closes it again.
  const target = operation
    ? (operation.pending?.key ?? operation.failedKey ?? operation.returnTargetKey)
    : null
  const [advancedOpen, setAdvancedOpen] = useState(() => isAdvancedRule(target))
  const [revealedFor, setRevealedFor] = useState(target)
  if (target !== revealedFor) {
    setRevealedFor(target)
    if (isAdvancedRule(target)) {
      setAdvancedOpen(true)
    }
  }

  const ruleRow = (key: WorkspaceCleanupRuleKey, description: string, badge?: string) => {
    const phase = operation?.pending?.key === key ? operation.pending.phase : null
    const failed = operation?.failedKey === key && !rules[key].enabled
    const errorId = `${idPrefix}-${key}-check-failed`
    const shownOn = phase === 'checking' || phase === 'enabling' ? true : rules[key].enabled
    // Every switch ignores a toggle while a change is in flight, the pending one included.
    const held = Boolean(operation?.busy) || phase !== null
    const previewEntry = !rules[key].enabled ? previewRule?.entries[key] : undefined
    const preloadedRule = preloadedMatches?.byRule[key]
    const checking =
      phase === 'checking' ||
      previewEntry?.state === 'loading' ||
      Boolean(preloadedMatches?.loading)
    const matchesFailed = rules[key].enabled && matchesError !== undefined
    const checkFailed =
      failed ||
      matchesFailed ||
      previewEntry?.state === 'error' ||
      Boolean(preloadedMatches?.failed && !preloadedRule)
    const canPreview = !shownOn && !rules[key].enabled && Boolean(previewRule) && !preloadedMatches
    const readyPreview =
      previewEntry?.state === 'ready'
        ? { matches: previewEntry.matches, version: previewEntry.version }
        : !rules[key].enabled && preloadedRule
          ? { matches: preloadedRule, version: 0 }
          : undefined
    return (
      <SearchableSetting {...search[key]} forceVisible={forceVisible}>
        <WorkspaceCleanupRuleRowCard
          label={<SettingsTitleWithBadge title={search[key].title} badge={badge} />}
          ruleTitle={search[key].title}
          description={description}
          enabled={rules[key].enabled}
          canPreview={canPreview}
          previewDisabled={disabled || held}
          checking={checking}
          checkFailed={checkFailed}
          errorId={failed ? errorId : undefined}
          onRetry={() =>
            failed
              ? operation?.onRetry()
              : matchesFailed
                ? matchesError.onRetry()
                : preloadedMatches
                  ? preloadedMatches.onRetry()
                  : previewRule?.onPreview(key)
          }
          onPreview={() => previewRule?.onPreview(key)}
          matches={matches?.[key] ?? preloadedRule}
          readyPreview={readyPreview}
          startCollapsed={Boolean(preloadedMatches)}
          alwaysShowChip={Boolean(preloadedMatches)}
          pinKeep={preloadedMatches?.pinKeepForRule?.(key)}
          control={
            <Switch
              ref={operation ? (element) => operation.switchRef(key, element) : undefined}
              // Shown On while its turn-on is checked or saved; screen readers hear the saved value.
              checked={shownOn}
              aria-checked={rules[key].enabled}
              aria-disabled={held ? true : undefined}
              aria-describedby={failed ? errorId : undefined}
              disabled={disabled}
              pending={
                phase === null
                  ? undefined
                  : shownOn && !rules[key].enabled
                    ? 'turning-on'
                    : 'saving'
              }
              onCheckedChange={() => {
                if (!held) {
                  onToggle(key)
                }
              }}
              aria-label={search[key].title}
            />
          }
        />
        {key === 'inactive' ? (
          <Collapse open={rules.inactive.enabled}>
            <InactiveRuleOptions
              key={inactiveDraftKey}
              rules={rules}
              onChange={onChange}
              disabled={disabled || Boolean(operation?.busy)}
            />
          </Collapse>
        ) : null}
      </SearchableSetting>
    )
  }

  if (botRule === 'only') {
    return <>{ruleRow('botWorkspaces', search.botWorkspaces.description)}</>
  }
  return (
    <>
      {botRule === 'included' ? ruleRow('botWorkspaces', search.botWorkspaces.description) : null}
      {ruleRow(
        'merged',
        search.merged.description,
        t('components.settings.workspaceCleanup.rules.recommended', 'Recommended')
      )}
      {ruleRow('unchanged', search.unchanged.description)}
      {ruleRow(
        'inactive',
        t(
          'components.settings.workspaceCleanup.rules.inactiveDescription',
          'No activity for {{count}} days.',
          { count: rules.inactive.afterDays, defaultValue_one: 'No activity for 1 day.' }
        )
      )}
      <SettingsGroupDisclosure
        description={t(
          'components.settings.workspaceCleanup.rules.advancedDescription',
          'Automation and orchestration worker workspaces'
        )}
        forceOpen={advancedMatches}
        // The page lines Advanced rows up with the others and keeps them open for a change.
        open={operation ? advancedOpen : undefined}
        onOpenChange={operation ? setAdvancedOpen : undefined}
        flush={flushAdvanced}
      >
        {ruleRow('automationRuns', search.automationRuns.description)}
        {ruleRow('orchestrationWorkers', search.orchestrationWorkers.description)}
      </SettingsGroupDisclosure>
    </>
  )
}

function InactiveRuleOptions({
  rules,
  onChange,
  disabled
}: {
  rules: WorkspaceCleanupRules
  onChange: RuleRowsProps['onChange']
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const setInactive = (patch: Partial<WorkspaceCleanupRules['inactive']>): void =>
    onChange((latest) => ({ ...latest, inactive: { ...latest.inactive, ...patch } }))
  return (
    <SettingsGroupNestedRows className="mb-2">
      <NumberField
        label={t('components.settings.workspaceCleanup.rules.inactiveFor', 'Inactive for')}
        value={rules.inactive.afterDays}
        min={WORKSPACE_CLEANUP_POLICY_MIN_DAYS}
        max={WORKSPACE_CLEANUP_POLICY_MAX_DAYS}
        integer
        suffix={t('components.settings.workspaceCleanup.rules.days', 'days')}
        disabled={disabled}
        onChange={(afterDays) => setInactive({ afterDays })}
        saveOnWindowClose={false}
      />
      {WORKSPACE_ARCHIVE_SUPPORTED ? (
        <SettingsRow
          label={t('components.settings.workspaceCleanup.rules.then', 'Then')}
          description={
            rules.inactive.action === 'archive'
              ? t(
                  'components.settings.workspaceCleanup.rules.archiveDescription',
                  'Archive frees disk space and keeps the workspace in the sidebar.'
                )
              : t(
                  'components.settings.workspaceCleanup.rules.deleteDescription',
                  'Delete removes the workspace and its folder.'
                )
          }
          control={
            <SettingsSegmentedControl<WorkspaceCleanupInactiveAction>
              size="sm"
              value={rules.inactive.action}
              onChange={(action) => setInactive({ action })}
              ariaLabel={t('components.settings.workspaceCleanup.rules.then', 'Then')}
              options={[
                {
                  value: 'archive',
                  disabled,
                  label: t('components.settings.workspaceCleanup.rules.archive', 'Archive')
                },
                {
                  value: 'delete',
                  disabled,
                  label: t('components.settings.workspaceCleanup.rules.delete', 'Delete')
                }
              ]}
            />
          }
        />
      ) : null}
    </SettingsGroupNestedRows>
  )
}
