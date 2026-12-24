import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { GhAccountBinding } from '../../../../../../shared/github/accounts/account-binding'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { GhAccountBindingInventory } from '../../../../../../shared/github/accounts/auth-types'
import { Button } from '../../../ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { useAppStore } from '@/store/index'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { useTranslate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'
import {
  isGhAccountBindingEnforced,
  listRepositoryGhBindableAccounts,
  validateRepositoryGhAccountBinding
} from '../../../../runtime/repository-github/repository-github-account'

type RepositoryGitHubAccountSectionProps = {
  repo: Repo
  updateRepo: (repoId: string, updates: { ghAccount?: GhAccountBinding | null }) => unknown
  forceVisible?: boolean
}

function accountKey(host: string, user: string): string {
  return `${host.toLowerCase()}\0${user.toLowerCase()}`
}

// Radix forbids empty item values; use a sentinel for inherited ambient login.
const AMBIENT_VALUE = '__ambient_gh_login__'

export function RepositoryGitHubAccountSection({
  repo,
  updateRepo,
  forceVisible
}: RepositoryGitHubAccountSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const [inventory, setInventory] = useState<GhAccountBindingInventory | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notEnforced, setNotEnforced] = useState(false)
  const loadGenerationRef = useRef(0)
  const selectLabelId = useId()

  // Bind to the repo owner and memoize by host identity.
  const ownerHost = parseExecutionHostId(getRepoExecutionHostId(repo))
  const ownerEnvironmentId = ownerHost?.kind === 'runtime' ? ownerHost.environmentId : null
  const runtimeTarget = useMemo(
    () => runtimeTargetForOwnerEnvironment(ownerEnvironmentId),
    [ownerEnvironmentId]
  )

  const loadInventory = useCallback(
    async (refreshCapability = false) => {
      const generation = ++loadGenerationRef.current
      setLoading(true)
      setError(null)
      try {
        const next = await listRepositoryGhBindableAccounts(
          runtimeTarget,
          { id: repo.id, path: repo.path },
          { refreshCapability }
        )
        if (generation !== loadGenerationRef.current) {
          return
        }
        setInventory(next)
      } catch (err) {
        if (generation !== loadGenerationRef.current) {
          return
        }
        setError(readIpcErrorDetail(err) ?? (err instanceof Error ? err.message : String(err)))
        setInventory(null)
      } finally {
        if (generation === loadGenerationRef.current) {
          setLoading(false)
        }
      }
    },
    [repo.id, repo.path, runtimeTarget]
  )

  useEffect(() => {
    void loadInventory()
  }, [
    loadInventory,
    repo.executionHostId,
    repo.connectionId,
    repo.gitRemoteIdentity?.canonicalKey,
    repo.ghAccount?.host,
    repo.ghAccount?.user
  ])

  const capabilityUnsupported = inventory?.capability === 'unsupported'
  const capabilityUnknown = inventory?.capability === 'unknown'
  const capabilityBlocksBinding = capabilityUnsupported || capabilityUnknown
  const selectedKey = repo.ghAccount ? accountKey(repo.ghAccount.host, repo.ghAccount.user) : ''
  const inventoryAccounts = inventory?.accounts ?? []
  const selectedInInventory = Boolean(
    repo.ghAccount &&
    inventoryAccounts.some((entry) => accountKey(entry.host, entry.user) === selectedKey)
  )

  const applyBinding = async (requested: GhAccountBinding | null) => {
    if (saving) {
      return
    }
    setSaving(true)
    setError(null)
    setNotEnforced(false)
    try {
      let resolved = requested
      if (requested) {
        const validation = await validateRepositoryGhAccountBinding(runtimeTarget, repo, requested)
        if (!validation.ok) {
          setError(
            validation.error === 'gh_multi_account_unsupported'
              ? t(
                  'auto.components.settings.RepositoryGitHubAccountSection.unsupported',
                  'This runtime’s GitHub CLI is too old for account binding (needs gh ≥ 2.40).'
                )
              : validation.error === 'gh_multi_account_capability_unknown'
                ? t(
                    'auto.components.settings.RepositoryGitHubAccountSection.capabilityUnknown',
                    'Could not determine whether this runtime’s GitHub CLI supports account binding. Retry.'
                  )
                : validation.error === 'gh_bound_account_not_keyring'
                  ? t(
                      'auto.components.settings.RepositoryGitHubAccountSection.envToken',
                      'Environment-token accounts cannot be bound. Use a keyring login.'
                    )
                  : validation.error === 'invalid_binding'
                    ? t(
                        'auto.components.settings.RepositoryGitHubAccountSection.invalidBinding',
                        'That GitHub account binding is invalid.'
                      )
                    : t(
                        'auto.components.settings.RepositoryGitHubAccountSection.unavailable',
                        'That GitHub account is unavailable on this runtime.'
                      )
          )
          return
        }
        resolved = validation.binding
      }
      const result = await Promise.resolve(updateRepo(repo.id, { ghAccount: resolved }))
      if (result === false) {
        setError(
          t(
            'auto.components.settings.RepositoryGitHubAccountSection.saveFailed',
            'Could not save the GitHub account binding.'
          )
        )
        return
      }
      const echoed = useAppStore.getState().repos.find((entry) => entry.id === repo.id)?.ghAccount
      if (!isGhAccountBindingEnforced(resolved, echoed)) {
        setNotEnforced(true)
      }
    } catch (err) {
      setError(readIpcErrorDetail(err) ?? (err instanceof Error ? err.message : String(err)))
    } finally {
      setSaving(false)
    }
  }

  return (
    <SearchableSetting
      title={t(
        'auto.components.settings.RepositoryGitHubAccountSection.b3249d1abc',
        'GitHub account'
      )}
      description={t(
        'auto.components.settings.RepositoryGitHubAccountSection.description',
        'Use a specific gh login for this project’s GitHub issue and pull request calls.'
      )}
      keywords={searchKeywords(
        [
          repo.displayName,
          {
            key: 'auto.components.settings.repository.search.9dc60d7f6d',
            fallback: 'github'
          },
          {
            key: 'auto.components.settings.repository.search.ghAccount',
            fallback: 'gh account'
          },
          {
            key: 'auto.components.settings.repository.search.githubAccountKeyword',
            fallback: 'github account'
          },
          {
            key: 'auto.components.settings.repository.search.login',
            fallback: 'login'
          },
          {
            key: 'auto.components.settings.repository.search.token',
            fallback: 'token'
          }
        ],
        t
      )}
      className="space-y-3 py-3"
      forceVisible={forceVisible}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <div className="text-sm font-semibold">
            {t(
              'auto.components.settings.RepositoryGitHubAccountSection.b3249d1abc',
              'GitHub account'
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.RepositoryGitHubAccountSection.longDescription',
              'Each gh call uses a temporary token from the selected keyring login. Project View keeps its usual login.'
            )}
          </p>
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center gap-1">
          <span id={selectLabelId} className="text-xs text-muted-foreground">
            {t('auto.components.settings.RepositoryGitHubAccountSection.selectLabel', 'Account')}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => void loadInventory(true)}
            disabled={loading || saving}
            aria-label={t(
              'auto.components.settings.RepositoryGitHubAccountSection.refreshAccounts',
              'Refresh GitHub accounts'
            )}
            title={t(
              'auto.components.settings.RepositoryGitHubAccountSection.refreshAccounts',
              'Refresh GitHub accounts'
            )}
            className="size-6 shrink-0"
          >
            <RefreshCw className={loading ? 'size-3.5 animate-spin' : 'size-3.5'} />
          </Button>
        </div>
        <Select
          value={repo.ghAccount ? selectedKey : AMBIENT_VALUE}
          disabled={loading || saving}
          onValueChange={(value) => {
            if (value === AMBIENT_VALUE) {
              if (repo.ghAccount) {
                void applyBinding(null)
              }
              return
            }
            if (repo.ghAccount && selectedKey === value) {
              return
            }
            const account = inventoryAccounts.find(
              (entry) => accountKey(entry.host, entry.user) === value
            )
            if (!account || account.source !== 'keyring') {
              return
            }
            void applyBinding({ host: account.host, user: account.user })
          }}
        >
          <SelectTrigger
            size="sm"
            className="h-auto! min-h-8 w-full text-left whitespace-normal wrap-anywhere"
            aria-labelledby={selectLabelId}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={AMBIENT_VALUE}>
              {t(
                'auto.components.settings.RepositoryGitHubAccountSection.ambient',
                'Default (ambient gh login)'
              )}
            </SelectItem>
            {repo.ghAccount && !selectedInInventory ? (
              // Retain the missing bound key for display, but disable reselection.
              <SelectItem value={selectedKey} disabled>
                {t(
                  'auto.components.settings.RepositoryGitHubAccountSection.unavailableOption',
                  '{{user}} @ {{host}} (unavailable)',
                  { user: repo.ghAccount.user, host: repo.ghAccount.host }
                )}
              </SelectItem>
            ) : null}
            {inventoryAccounts.map((account) => {
              const key = accountKey(account.host, account.user)
              const disabled = account.source !== 'keyring' || capabilityBlocksBinding
              const label =
                account.source === 'keyring'
                  ? `${account.user} @ ${account.host}`
                  : `${account.user} @ ${account.host} (${account.envToken ?? 'env'})`
              return (
                <SelectItem key={key} value={key} disabled={disabled}>
                  {label}
                </SelectItem>
              )
            })}
          </SelectContent>
        </Select>
      </div>

      {capabilityUnsupported ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.RepositoryGitHubAccountSection.capabilityBlocked',
            'Binding is unavailable until this runtime’s GitHub CLI supports `gh auth token --user` (gh ≥ 2.40).'
          )}
        </p>
      ) : null}
      {capabilityUnknown ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.RepositoryGitHubAccountSection.capabilityUnknownHint',
            'Could not determine GitHub CLI account-binding support on this runtime. Clear the binding or retry.'
          )}
        </p>
      ) : null}
      {notEnforced ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.RepositoryGitHubAccountSection.notEnforced',
            'Saved, but not enforced by this runtime (mixed-version host).'
          )}
        </p>
      ) : null}
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </SearchableSetting>
  )
}
