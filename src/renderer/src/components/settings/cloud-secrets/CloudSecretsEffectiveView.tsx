import { Layers } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  CloudSecretScope,
  CloudSecretsEffective
} from '../../../../../shared/cloud-secrets/cloud-secrets-wire'
import { Badge } from '../../ui/badge'
import { CloudSecretChips } from './CloudSecretVmBadge'
import { InlineError } from '../../ui/inline-error'
import { Skeleton } from '../../ui/skeleton'
import { CloudEmptyState } from '../orca-cloud/CloudEmptyState'
import { cloudSecretScopeLabel, cloudSecretsErrorCopy } from './cloud-secrets-copy'
import { CloudSecretHint } from './CloudSecretHint'
import type { Loadable } from './use-cloud-secrets'
import { SettingsGroup } from '../section-layout/SettingsGroup'

const DEFAULT_PRECEDENCE: CloudSecretsEffective['precedence'] = {
  env: ['repo', 'personal', 'org'],
  agent_key: ['org', 'repo', 'personal']
}

function chain(scopes: readonly CloudSecretScope[], t: Translate): Record<string, string> {
  const [first = 'repo', second = 'personal', third = 'org'] = scopes
  return {
    first: cloudSecretScopeLabel(first, t),
    second: cloudSecretScopeLabel(second, t),
    third: cloudSecretScopeLabel(third, t)
  }
}

/** How a name set in several scopes resolves, one sentence per kind. */
function CloudSecretsPrecedence({
  precedence = DEFAULT_PRECEDENCE
}: {
  precedence?: CloudSecretsEffective['precedence']
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <ul className="space-y-1 text-settings-detail text-muted-foreground">
      <li>
        {t(
          'cloudSecrets.precedence.envSentence',
          'Variables set in more than one place: {{first}} wins over {{second}}, which wins over {{third}}.',
          chain(precedence.env, t)
        )}
      </li>
      <li>
        {t(
          'cloudSecrets.precedence.agentSentence',
          'Agent keys: {{first}} wins over {{second}}, which wins over {{third}}, so a team key covers everyone.',
          chain(precedence.agent_key, t)
        )}
      </li>
    </ul>
  )
}

/** Every name a workspace would get, which scope supplies it, and what that hides. */
export function CloudSecretsEffectiveView({
  effective,
  onRetry
}: {
  effective: Loadable<CloudSecretsEffective>
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  if (effective.status === 'loading') {
    return (
      <SettingsGroup>
        <div aria-busy="true">
          {[0, 1].map((row) => (
            <div key={row} data-settings-row="" className="flex items-center gap-3 py-3">
              <Skeleton className="h-3 w-40" />
              <Skeleton className="ml-auto h-3 w-20" />
            </div>
          ))}
          <span className="sr-only">{t('cloudSecrets.list.loading', 'Loading secrets…')}</span>
        </div>
      </SettingsGroup>
    )
  }
  if (effective.status === 'failed') {
    return (
      <InlineError
        title={cloudSecretsErrorCopy(effective.error, t)}
        retryLabel={t('cloudSecrets.list.retry', 'Try again')}
        onRetry={onRetry}
      />
    )
  }
  const { secrets, precedence, caller } = effective.value
  return (
    <div className="space-y-3">
      <CloudSecretsPrecedence precedence={precedence} />
      {secrets.length === 0 ? (
        <SettingsGroup>
          <CloudEmptyState
            icon={Layers}
            title={t('cloudSecrets.effective.emptyTitle', 'Nothing is injected yet')}
            description={t(
              'cloudSecrets.effective.emptyDetail',
              'Secrets you add in any scope show up here with the scope that wins.'
            )}
          />
        </SettingsGroup>
      ) : (
        // The group's card with the table spanning it; the first and last cells keep its 20px inset.
        <SettingsGroup bodyClassName="px-0">
          <table className="w-full table-fixed text-xs">
            <colgroup>
              <col />
              <col className="w-28" />
              <col className="w-24" />
              <col className="w-40" />
            </colgroup>
            <thead className="sr-only">
              <tr>
                <th>{t('cloudSecrets.effective.name', 'Name')}</th>
                <th>{t('cloudSecrets.effective.winner', 'From')}</th>
                <th>{t('cloudSecrets.effective.value', 'Value')}</th>
                <th>{t('cloudSecrets.effective.shadowed', 'Overrides')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {secrets.map((secret) => (
                <tr key={secret.name} className="align-middle">
                  <td className="py-2.5 pr-3 pl-5">
                    <span className="flex min-w-0 flex-col items-start gap-1">
                      <code className="font-mono break-all">{secret.name}</code>
                      <CloudSecretChips name={secret.name} />
                    </span>
                  </td>
                  <td className="px-3 py-2.5">
                    <Badge variant="outline">{cloudSecretScopeLabel(secret.scope, t)}</Badge>
                  </td>
                  <td className="px-3 py-2.5 font-mono whitespace-nowrap text-muted-foreground">
                    <CloudSecretHint
                      hint={secret.hint}
                      canSeeHints={caller.canWrite[secret.scope]}
                    />
                  </td>
                  <td className="truncate py-2.5 pr-5 pl-3 text-muted-foreground">
                    {secret.shadowed.length > 0
                      ? t('cloudSecrets.effective.overrides', 'Overrides {{scopes}}', {
                          scopes: secret.shadowed
                            .map((entry) => cloudSecretScopeLabel(entry.scope, t))
                            .join(', ')
                        })
                      : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </SettingsGroup>
      )}
    </div>
  )
}
