import { useState } from 'react'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  hasEnabledWorkspaceCleanupRule,
  withEveryRuleOff,
  type RepoWorkspaceCleanupPolicy,
  type WorkspaceCleanupRules
} from '../../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupPreview } from '../../../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { isSameRepoRow } from '@/store/repos/repo-host-identity'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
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

type PolicyChoice = 'global' | RepoWorkspaceCleanupPolicy['mode']
type ChangeRequest = Omit<WorkspaceCleanupRuleChangeRequest, 'rows'>

const EVALUATE_TIMEOUT_MS = 10 * 60 * 1000

/** A project's own cleanup rules; absent follows the rules of the host that owns the project. */
export function RepositoryWorkspaceCleanupSection({
  repo,
  updateRepo,
  forceVisible
}: {
  repo: Repo
  updateRepo: (
    repoId: string,
    updates: { workspaceCleanupPolicy: RepoWorkspaceCleanupPolicy | null }
  ) => void | Promise<boolean>
  forceVisible: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const searchQuery = useAppStore((state) => state.settingsSearchQuery)
  const settings = useAppStore((state) => state.settings)
  const updateSettings = useAppStore((state) => state.updateSettings)
  const owner = resolveRepoWorkspaceCleanupOwner(repo)
  const ownerKey = owner?.kind === 'environment' ? owner.environmentId : 'local'
  const { hostRules, readLatest } = useWorkspaceCleanupHostRules(owner, settings, updateSettings)
  const [unsupportedOwner, setUnsupportedOwner] = useState<string | null>(null)
  const repoOverrideSupported = unsupportedOwner !== ownerKey
  const supportsBotWorkspaces = hostRules.state === 'ready' ? hostRules.supportsBotWorkspaces : true
  const policy = repo.workspaceCleanupPolicy
  const entry = getRepositoryWorkspaceCleanupSearchEntry(repo, t)
  const search = getWorkspaceCleanupSettingsSearchParts()

  const serialize = (next: RepoWorkspaceCleanupPolicy | null): RepoWorkspaceCleanupPolicy | null =>
    next?.mode === 'custom'
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: older 5-rule hosts omit botWorkspaces.
        ({
          mode: 'custom',
          rules: serializeWorkspaceCleanupRulesForHost(next.rules, supportsBotWorkspaces)
        } as RepoWorkspaceCleanupPolicy)
      : next

  const previewPolicy = (candidatePolicy: RepoWorkspaceCleanupPolicy | null) =>
    callRuntimeRpc<WorkspaceCleanupPreview>(
      owner ?? { kind: 'local' },
      'workspaceCleanup.preview',
      { repoOverride: { repoId: repo.id, policy: serialize(candidatePolicy) } },
      { timeoutMs: EVALUATE_TIMEOUT_MS }
    )

  const flow = useWorkspaceCleanupChangeFlow<
    { currentPolicy: RepoWorkspaceCleanupPolicy | null; globalRules: WorkspaceCleanupRules },
    RepoWorkspaceCleanupPolicy | null
  >({
    owner: owner ?? { kind: 'local' },
    readBaseline: async () => {
      const globalRules = await readLatest()
      const liveRepo = useAppStore.getState().repos.find((r) => isSameRepoRow(r, repo))
      const currentPolicy = (liveRepo ? liveRepo.workspaceCleanupPolicy : policy) ?? null
      return globalRules ? { currentPolicy, globalRules } : null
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

  // Cleanup never removes folder projects or unmigrated SSH hosts, and a paired browser reads its
  // own settings rather than the global rules of the host it pairs with.
  if (
    !owner ||
    hostRules.state !== 'ready' ||
    isFolderRepo(repo) ||
    isWebClientLocation() ||
    !(forceVisible || matchesSettingsSearch(searchQuery, entry))
  ) {
    return null
  }
  const choice: PolicyChoice = policy?.mode ?? 'global'
  const globalSummary = formatWorkspaceCleanupRuleSummary(hostRules.rules, t)
  const disableIgnoredRequest: ChangeRequest = {
    kind: 'disable-ignored-files',
    ruleTitle: search.keepIgnoredFiles.title
  }

  const choose = (next: string): void => {
    if (next === choice) {
      return
    }
    const dialogRuleTitle = t(
      'components.settings.repository.workspaceCleanup.dialogRuleTitle',
      'cleanup rules for {{name}}',
      { name: repo.displayName }
    )
    void flow.applyChange({
      buildNext: ({ currentPolicy, globalRules }) =>
        next === 'off'
          ? { mode: 'off' }
          : next === 'custom'
            ? {
                mode: 'custom',
                rules: currentPolicy?.mode === 'off' ? withEveryRuleOff(globalRules) : globalRules
              }
            : null,
      request: ({ currentPolicy, globalRules }) =>
        next !== 'global'
          ? null
          : currentPolicy?.mode === 'custom' &&
              currentPolicy.rules.keepWhen === 'any-local-files' &&
              globalRules.keepWhen === 'uncommitted'
            ? disableIgnoredRequest
            : { kind: 'change', ruleTitle: dialogRuleTitle }
    })
  }

  const applyCustomChange = (
    mutate: (rules: WorkspaceCleanupRules) => WorkspaceCleanupRules,
    request: (current: WorkspaceCleanupRules, next: WorkspaceCleanupRules) => ChangeRequest | null,
    pendingKey?: WorkspaceCleanupRuleKey,
    initialPhase?: 'checking' | 'saving'
  ) =>
    flow.applyChange({
      buildNext: ({ currentPolicy }) =>
        currentPolicy?.mode === 'custom'
          ? { mode: 'custom', rules: mutate(currentPolicy.rules) }
          : undefined,
      request: ({ currentPolicy }, next) =>
        currentPolicy?.mode === 'custom' && next?.mode === 'custom'
          ? request(currentPolicy.rules, next.rules)
          : null,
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
    >
      <SearchableSetting {...entry} className="space-y-2 py-3" forceVisible={forceVisible}>
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-semibold">{entry.title}</p>
            <p className="text-xs text-muted-foreground">
              {choice === 'global'
                ? t(
                    'components.settings.repository.workspaceCleanup.usingGlobal',
                    'Using global: {{rules}}',
                    { rules: globalSummary }
                  )
                : t(
                    'components.settings.repository.workspaceCleanup.globalDefault',
                    'Global default: {{rules}}',
                    { rules: globalSummary }
                  )}
            </p>
          </div>
          <Select value={choice} onValueChange={choose} disabled={flow.busy}>
            <SelectTrigger size="sm" className="h-8 w-[132px]" aria-label={entry.title}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="global">
                {t('components.settings.repository.workspaceCleanup.useGlobal', 'Use global')}
              </SelectItem>
              <SelectItem value="off">
                {t('components.settings.repository.workspaceCleanup.off', 'Off')}
              </SelectItem>
              <SelectItem value="custom">
                {t('components.settings.repository.workspaceCleanup.custom', 'Custom')}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        {policy?.mode === 'custom' ? (
          <div className="ml-4 border-l border-border pl-4">
            <WorkspaceCleanupRuleRows
              rules={policy.rules}
              botRule={supportsBotWorkspaces ? 'included' : 'hidden'}
              forceVisible
              previewRule={repoOverrideSupported ? rulePreviews : undefined}
              operation={flow.operation}
              inactiveDraftKey={flow.unsavedChanges}
              onToggle={(key) => {
                const enabled = !policy.rules[key].enabled
                void applyCustomChange(
                  (rules) => setWorkspaceCleanupRuleEnabled(rules, key, enabled),
                  () => (enabled ? { kind: 'enable', ruleTitle: search[key].title } : null),
                  key,
                  enabled ? 'checking' : 'saving'
                ).then((outcome) => flow.settleFocus(key, outcome))
              }}
              onChange={(change) =>
                void applyCustomChange(
                  change,
                  (prev, next) =>
                    next.inactive.afterDays < prev.inactive.afterDays ||
                    (next.inactive.action === 'delete' && prev.inactive.action !== 'delete')
                      ? { kind: 'change', ruleTitle: search.inactive.title }
                      : null,
                  'inactive'
                )
              }
            />
            <div className="border-t border-border">
              <SearchableSetting {...search.keepIgnoredFiles} forceVisible>
                <SettingsSwitchRow
                  label={search.keepIgnoredFiles.title}
                  description={search.keepIgnoredFiles.description}
                  checked={policy.rules.keepWhen === 'any-local-files'}
                  disabled={flow.busy}
                  onChange={() => {
                    const keepIgnored = policy.rules.keepWhen !== 'any-local-files'
                    void applyCustomChange(
                      (rules) => ({
                        ...rules,
                        keepWhen: keepIgnored ? 'any-local-files' : 'uncommitted'
                      }),
                      () => (keepIgnored ? null : disableIgnoredRequest)
                    )
                  }}
                />
              </SearchableSetting>
            </div>
          </div>
        ) : null}
      </SearchableSetting>
      <WorkspaceCleanupRuleChangeDialog
        request={flow.pendingChange}
        onCancel={flow.cancelChange}
        onConfirm={flow.confirmChange}
        onCloseAutoFocus={flow.returnFocusAfterDialog}
      />
    </SettingsGroup>
  )
}
