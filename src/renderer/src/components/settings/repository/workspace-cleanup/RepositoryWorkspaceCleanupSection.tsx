import { useRef, useState } from 'react'
import type { Project } from '#shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  hasEnabledWorkspaceCleanupRule,
  withEveryRuleOff,
  type RepoWorkspaceCleanupPolicy,
  type WorkspaceCleanupRules
} from '../../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { isSameRepoRow } from '@/store/repos/repo-host-identity'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../../form-controls/SettingsFormControls'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import {
  serializeWorkspaceCleanupRulesForHost,
  useWorkspaceCleanupHostRules
} from '../../workspace-cleanup/use-workspace-cleanup-host-rules'
import { WorkspaceCleanupRuleRows } from '../../workspace-cleanup/workspace-cleanup-rule-rows'
import {
  setWorkspaceCleanupRuleEnabled,
  type WorkspaceCleanupRuleKey
} from '../../workspace-cleanup/workspace-cleanup-rule-keys'
import { formatWorkspaceCleanupRuleSummary } from '../../workspace-cleanup/workspace-cleanup-rule-summary'
import {
  getRepositoryWorkspaceCleanupSearchEntry,
  resolveRepoWorkspaceCleanupOwner
} from './repository-workspace-cleanup-search'
import { isRepoEligibleForWorkspaceCleanupSettings } from './repository-workspace-cleanup-eligibility'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { matchesSettingsSearch } from '../../search/settings-search'
import {
  WorkspaceCleanupRuleChangeDialog,
  type WorkspaceCleanupRuleChangeRequest
} from '../../workspace-cleanup/workspace-cleanup-rule-change-dialog'
import { getWorkspaceCleanupSettingsSearchParts } from '../../workspace-cleanup/workspace-cleanup-settings-search'
import { useWorkspaceCleanupChangeFlow } from '../../workspace-cleanup/use-workspace-cleanup-change-flow'
import { useWorkspaceCleanupRulePreviews } from '../../workspace-cleanup/use-workspace-cleanup-rule-previews'
import { appStoreActions } from '@/store/actions'

type Policy = RepoWorkspaceCleanupPolicy | null
type Baseline = { currentPolicy: Policy; globalRules: WorkspaceCleanupRules }
type PolicyChoice = 'global' | RepoWorkspaceCleanupPolicy['mode']
type ChangeRequest = Omit<WorkspaceCleanupRuleChangeRequest, 'rows'>

const EVALUATE_TIMEOUT_MS = 10 * 60 * 1000

/** A project's own cleanup rules; absent follows the rules of the host that owns the project. */
export function RepositoryWorkspaceCleanupSection({
  repo,
  project,
  updateRepo,
  forceVisible
}: {
  repo: Repo
  project?: Project | null
  updateRepo: (
    repoId: string,
    updates: { workspaceCleanupPolicy: RepoWorkspaceCleanupPolicy | null }
  ) => void | Promise<boolean>
  forceVisible: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const settings = useAppStoreKey('settings')
  const repoWorktrees = useAppStoreEntry('worktreesByRepo', isFolderRepo(repo) ? repo.id : null)
  const updateSettings = appStoreActions.updateSettings
  const owner = resolveRepoWorkspaceCleanupOwner(repo)
  const target = owner ?? { kind: 'local' as const }
  const ownerKey = owner?.kind === 'environment' ? owner.environmentId : 'local'
  const { hostRules, readLatest } = useWorkspaceCleanupHostRules(owner, settings, updateSettings)
  const [unsupportedOwner, setUnsupportedOwner] = useState<string | null>(null)
  const policyControlRef = useRef<HTMLDivElement | null>(null)
  const repoOverrideSupported = unsupportedOwner !== ownerKey
  const supportsBotWorkspaces = hostRules.state === 'ready' ? hostRules.supportsBotWorkspaces : true
  const policy = repo.workspaceCleanupPolicy
  const entry = getRepositoryWorkspaceCleanupSearchEntry(repo, t)
  const search = getWorkspaceCleanupSettingsSearchParts()

  const serialize = (next: Policy): Policy =>
    next?.mode === 'custom'
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: older 5-rule hosts omit botWorkspaces.
        ({
          mode: 'custom',
          rules: serializeWorkspaceCleanupRulesForHost(next.rules, supportsBotWorkspaces)
        } as RepoWorkspaceCleanupPolicy)
      : next

  const previewPolicy = (candidate: Policy) =>
    callRuntimeRpc(
      target,
      'workspaceCleanup.preview',
      { repoOverride: { repoId: repo.id, policy: serialize(candidate) } },
      { timeoutMs: EVALUATE_TIMEOUT_MS }
    )

  const flow = useWorkspaceCleanupChangeFlow<Baseline, Policy>({
    owner: target,
    readBaseline: async () => {
      const globalRules = await readLatest()
      const live = useAppStore.getState().repos.find((r) => isSameRepoRow(r, repo))
      return globalRules
        ? { currentPolicy: (live ? live.workspaceCleanupPolicy : policy) ?? null, globalRules }
        : null
    },
    shouldPreview: (baseline, next) =>
      next?.mode !== 'off' &&
      hasEnabledWorkspaceCleanupRule(next?.mode === 'custom' ? next.rules : baseline.globalRules),
    previewPair: (baseline, next) =>
      repoOverrideSupported
        ? Promise.all([previewPolicy(next), previewPolicy(baseline.currentPolicy)])
        : Promise.resolve(null),
    onPreviewUnsupported: () => setUnsupportedOwner(ownerKey),
    toastOnSaveFalse: true,
    save: async (next) =>
      (await Promise.resolve(updateRepo(repo.id, { workspaceCleanupPolicy: serialize(next) }))) !==
      false
  })

  const rulePreviews = useWorkspaceCleanupRulePreviews({
    scopeKey: `${ownerKey}:${repo.id}`,
    rules: policy?.mode === 'custom' ? policy.rules : null,
    busy: flow.busy,
    runPreview: (rules) => previewPolicy({ mode: 'custom', rules }),
    onUnsupported: () => setUnsupportedOwner(ownerKey)
  })

  // Cleanup never removes plain non-Git folder projects or unmigrated SSH hosts, and a paired
  // browser reads its own settings rather than the global rules of the host it pairs with.
  const folderProjectIneligible = !isRepoEligibleForWorkspaceCleanupSettings({
    repo,
    project,
    repoWorktrees
  })
  if (
    !owner ||
    hostRules.state !== 'ready' ||
    folderProjectIneligible ||
    isWebClientLocation() ||
    !(forceVisible || matchesSettingsSearch(searchQuery, entry))
  ) {
    return null
  }
  const choice: PolicyChoice = policy?.mode ?? 'global'
  const globalSummary = formatWorkspaceCleanupRuleSummary(hostRules.rules, t)
  const ignoreReq: ChangeRequest = {
    kind: 'disable-ignored-files',
    ruleTitle: search.keepIgnoredFiles.title
  }

  const choose = (next: PolicyChoice): void => {
    if (next === choice) {
      return
    }
    const activeEl =
      document.activeElement instanceof HTMLElement &&
      policyControlRef.current?.contains(document.activeElement)
        ? document.activeElement
        : (policyControlRef.current?.querySelector<HTMLButtonElement>(
            '[role="radio"][aria-checked="true"]'
          ) ?? null)
    void flow.applyChange({
      returnFocusEl: activeEl,
      buildNext: ({ currentPolicy: p, globalRules: g }) =>
        next === 'off'
          ? { mode: 'off' }
          : next === 'custom'
            ? p?.mode === 'custom'
              ? undefined
              : { mode: 'custom', rules: p?.mode === 'off' ? withEveryRuleOff(g) : g }
            : null,
      request: ({ currentPolicy: p, globalRules: g }) =>
        next !== 'global'
          ? null
          : p?.mode === 'custom' &&
              p.rules.keepWhen === 'any-local-files' &&
              g.keepWhen === 'uncommitted'
            ? ignoreReq
            : {
                kind: 'change',
                ruleTitle: t(
                  'components.settings.repository.workspaceCleanup.dialogRuleTitle',
                  'cleanup rules for {{name}}',
                  { name: repo.displayName }
                )
              }
    })
  }

  const applyCustomChange = (
    mutate: (rules: WorkspaceCleanupRules) => WorkspaceCleanupRules,
    request: (current: WorkspaceCleanupRules, next: WorkspaceCleanupRules) => ChangeRequest | null,
    pendingKey?: WorkspaceCleanupRuleKey,
    initialPhase?: 'checking' | 'saving'
  ) =>
    flow.applyChange({
      buildNext: ({ currentPolicy: p }) =>
        p?.mode === 'custom' ? { mode: 'custom', rules: mutate(p.rules) } : undefined,
      request: ({ currentPolicy: p }, next) =>
        p?.mode === 'custom' && next?.mode === 'custom' ? request(p.rules, next.rules) : null,
      pendingKey,
      initialPhase
    })

  return (
    <SettingsGroup
      title={t('components.settings.repository.workspaceCleanup.title', 'Workspace cleanup')}
      description={t(
        'components.settings.repository.workspaceCleanup.description',
        'Rules for {{name}} only. Use global follows Settings / Workspace Cleanup.',
        { name: repo.displayName }
      )}
      wrapAction
      action={
        <div ref={policyControlRef}>
          <SettingsSegmentedControl<PolicyChoice>
            size="sm"
            value={choice}
            onChange={choose}
            ariaLabel={entry.title}
            options={[
              {
                value: 'off',
                disabled: flow.busy,
                label: t('components.settings.repository.workspaceCleanup.off', 'Off')
              },
              {
                value: 'global',
                disabled: flow.busy,
                label: t('components.settings.repository.workspaceCleanup.useGlobal', 'Use global')
              },
              {
                value: 'custom',
                disabled: flow.busy,
                label: t('components.settings.repository.workspaceCleanup.custom', 'Custom')
              }
            ]}
          />
        </div>
      }
    >
      {policy?.mode === 'custom' ? (
        <SearchableSetting {...entry} forceVisible={forceVisible}>
          <WorkspaceCleanupRuleRows
            rules={policy.rules}
            botRule={supportsBotWorkspaces ? 'included' : 'hidden'}
            flushAdvanced
            forceVisible
            previewRule={repoOverrideSupported ? rulePreviews : undefined}
            operation={flow.operation}
            inactiveDraftKey={flow.unsavedChanges}
            onToggle={(key) => {
              const enabled = !policy.rules[key].enabled
              void applyCustomChange(
                (r) => setWorkspaceCleanupRuleEnabled(r, key, enabled),
                () => (enabled ? { kind: 'enable', ruleTitle: search[key].title } : null),
                key,
                enabled ? 'checking' : 'saving'
              ).then((o) => flow.settleFocus(key, o))
            }}
            onChange={(change) =>
              void applyCustomChange(
                change,
                (p, n) =>
                  n.inactive.afterDays < p.inactive.afterDays ||
                  (n.inactive.action === 'delete' && p.inactive.action !== 'delete')
                    ? { kind: 'change', ruleTitle: search.inactive.title }
                    : null,
                'inactive'
              )
            }
          />
          <SearchableSetting {...search.keepIgnoredFiles} forceVisible>
            <SettingsSwitchRow
              label={search.keepIgnoredFiles.title}
              description={search.keepIgnoredFiles.description}
              checked={policy.rules.keepWhen === 'any-local-files'}
              disabled={flow.busy}
              onChange={() => {
                const keep = policy.rules.keepWhen !== 'any-local-files'
                void applyCustomChange(
                  (r) => ({ ...r, keepWhen: keep ? 'any-local-files' : 'uncommitted' }),
                  () => (keep ? null : ignoreReq)
                )
              }}
            />
          </SearchableSetting>
        </SearchableSetting>
      ) : (
        <SearchableSetting {...entry} className="py-3" forceVisible={forceVisible}>
          <div className="rounded-lg bg-muted/35 px-3.5 py-2.5 text-xs text-muted-foreground ring-1 ring-border/60">
            {choice === 'off'
              ? t(
                  'components.settings.repository.workspaceCleanup.paused',
                  'Automatic cleanup is paused for {{name}}.',
                  { name: repo.displayName }
                )
              : t(
                  'components.settings.repository.workspaceCleanup.followingGlobal',
                  'Following Global rules: {{rules}}.',
                  { rules: globalSummary }
                )}
          </div>
        </SearchableSetting>
      )}
      <WorkspaceCleanupRuleChangeDialog {...flow.dialogProps} />
    </SettingsGroup>
  )
}
