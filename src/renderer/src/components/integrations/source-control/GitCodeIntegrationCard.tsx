import {
  usePreflightCardStatuses,
  type ReviewProviderCardProps
} from './source-control-preflight-card-status'
import type { SettingsHostScope } from '../../settings/host-scope/settings-host-scope'
import type { PreflightStatusHost } from '@/store/slices/preflight/preflight'
import { useState, useEffect } from 'react'
import { GitPullRequestArrow } from 'lucide-react'
import type { GitCodeConnectionStatus } from '../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { IntegrationCardShell } from '../presentation/integration-card-shell'
import {
  ProviderAccountScopeDetails,
  integrationStatusLabel
} from './cli-source-control-integration-cards'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { selectRepoByIdForActiveWorkspace } from '@/store/repos/active-workspace-repository'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { gitCodeAccessLabel } from './gitcode-access-label'

export function GitCodeIntegrationCard({
  hostScope,
  pickedPreflight
}: ReviewProviderCardProps): React.JSX.Element {
  const preflight = usePreflightCardStatuses('gitcode', pickedPreflight)
  const host = hostScope?.available === false ? null : preflight.host
  const environmentId = host?.target.kind === 'environment' ? host.target.environmentId : null
  const repo = useAppStoreFields(
    ['repos', 'activeRepoId', 'activeWorkspaceExecutionHostId'],
    (state) => selectRepoByIdForActiveWorkspace(state, state.activeRepoId)
  )
  const repoId =
    repo &&
    host &&
    !repo.connectionId &&
    getRepoExecutionHostId(repo) === getRuntimeTargetHostId(host.target)
      ? repo.id
      : undefined
  return (
    <ConnectionCard
      key={JSON.stringify([host?.target.kind, environmentId, repoId])}
      environmentId={environmentId}
      repoId={repoId}
      hostScope={hostScope}
      host={host}
    />
  )
}

function ConnectionCard({
  environmentId,
  repoId,
  hostScope,
  host
}: {
  hostScope?: SettingsHostScope
  repoId?: string
  environmentId: string | null
  host: PreflightStatusHost | null
}): React.JSX.Element {
  const t = useTranslate()
  const ready = Boolean(host)
  const [revision, refresh] = useState(0)
  const [result, setResult] = useState<GitCodeConnectionStatus | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!ready) {
      return
    }
    let active = true
    void callRuntimeRpc<GitCodeConnectionStatus>(
      environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
      'gitcode.testConnection',
      { repoId }
    ).then(
      (data) => {
        if (active) {
          setResult(data)
        }
      },
      () => {
        if (active) {
          setFailed(true)
        }
      }
    )
    return () => {
      active = false
    }
  }, [environmentId, repoId, revision, ready])
  const connected = Boolean(result?.account)
  const status = connected
    ? 'connected'
    : result?.access === 'not-installed'
      ? 'not-installed'
      : result?.access === 'unauthorized'
        ? 'not-authenticated'
        : 'unavailable'
  return (
    <IntegrationCardShell
      icon={<GitPullRequestArrow className="size-5" />}
      name="GitCode"
      description={t('gitcode.viaCli', 'Via gc CLI')}
      checking={hostScope?.available !== false && !result && !failed}
      statusLabel={integrationStatusLabel(status, t)}
      statusTone={connected ? 'connected' : 'attention'}
    >
      <ProviderAccountScopeDetails host={host} hostScope={hostScope}>
        {(result || failed) && (
          <p className="text-xs text-muted-foreground">
            {[
              result?.account,
              result?.access === 'no-repository' && result.account
                ? null
                : gitCodeAccessLabel(result?.access ?? 'unavailable', t)
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        )}
        <Button
          disabled={!ready}
          variant="ghost"
          size="sm"
          onClick={() => {
            setResult(null)
            setFailed(false)
            refresh((n) => n + 1)
          }}
        >
          {t('gitcode.test', 'Test connection')}
        </Button>
      </ProviderAccountScopeDetails>
    </IntegrationCardShell>
  )
}
