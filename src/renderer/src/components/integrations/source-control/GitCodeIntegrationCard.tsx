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
  integrationStatusLabel,
  RecheckButton
} from './cli-source-control-integration-cards'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useActiveRepo } from '@/store/repos/use-repository-catalog'
import { gitCodeAccessLabel } from './gitcode-access-label'
import type { ReviewProviderCardProps } from './source-control-preflight-card-status'
import { usePreflightCardStatuses } from './source-control-preflight-card-status'

export function GitCodeIntegrationCard({
  hostScope,
  pickedPreflight
}: ReviewProviderCardProps): React.JSX.Element {
  const preflight = usePreflightCardStatuses('gc', pickedPreflight)
  const { host } = preflight
  const environmentId = host?.target.kind === 'environment' ? host.target.environmentId : null
  const repo = useActiveRepo()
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
      host={host}
      hostScope={hostScope}
      unavailable={preflight.unavailable}
      unreachableNote={preflight.unreachableNote}
      canRecheck={preflight.canRecheck}
      onRecheck={preflight.refresh}
    />
  )
}

function ConnectionCard({
  environmentId,
  repoId,
  host,
  hostScope,
  unavailable,
  unreachableNote,
  canRecheck,
  onRecheck
}: {
  repoId?: string
  environmentId: string | null
  host: PreflightStatusHost | null
  hostScope?: ReviewProviderCardProps['hostScope']
  unavailable: boolean
  unreachableNote?: string | null
  canRecheck?: boolean
  onRecheck: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const ready = Boolean(host) && !unavailable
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
      actions={
        unreachableNote ? <RecheckButton onClick={canRecheck === false ? null : onRecheck} /> : null
      }
      checking={Boolean(host) && !result && !failed}
      statusLabel={integrationStatusLabel(status, t)}
      statusTone={connected ? 'connected' : 'attention'}
    >
      {unreachableNote ? (
        <p className="text-xs text-muted-foreground">{unreachableNote}</p>
      ) : (
        !host && (
          <p className="text-xs text-muted-foreground">
            {t('gitcode.unavailable', 'GitCode connection unavailable')}
          </p>
        )
      )}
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
