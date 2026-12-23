import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { isCredentialName } from '../../../../shared/quibo/credential-names'
import type { QuiboSecretsReady } from '../../../../shared/quibo/organisation-secrets'
import { QuiboHeldBackBadge } from './QuiboSecretRow'

/** The organisation's names that the environment on screen does not replace. */
export function QuiboInheritedSecrets({
  state: { organisation, app, guarded },
  ownNames,
  development
}: {
  state: QuiboSecretsReady
  ownNames: readonly string[]
  development: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const inherited = organisation.filter(({ name }) => !ownNames.includes(name))
  if (inherited.length === 0) {
    return null
  }
  const held =
    development && app?.sharing === 'several-organisations'
      ? t(
          'quibo.shell.secrets.severalOrganisations',
          'Agents of this app do not get these: its repository is in more than one organisation on this computer.'
        )
      : development && app?.sharing === 'apps-unread'
        ? t(
            'quibo.shell.secrets.appsUnread',
            'Agents of this app do not get these yet: Quibo has to read the apps of every organisation on this computer first.'
          )
        : development && app?.sharing === 'not-matched'
          ? t(
              'quibo.shell.secrets.notMatched',
              'Agents of this app do not get these: its repository could not be matched to the organisation’s app by Git remote or folder.'
            )
          : null
  return (
    <div data-testid="quibo-inherited-secrets" className="space-y-2">
      <h3 className="text-xs font-medium text-muted-foreground">
        {t('quibo.shell.secrets.inherited', 'Inherited from org secrets ({{total}})', {
          total: inherited.length
        })}
      </h3>
      <ul className="flex flex-wrap gap-1.5">
        {inherited.map(({ name }) => (
          <li
            key={name}
            className="flex max-w-full items-center gap-1.5 rounded-md border border-border px-2 py-0.5 font-mono text-xs text-muted-foreground"
            title={name}
          >
            <span className="truncate">{name}</span>
            {development && guarded && isCredentialName(name) ? <QuiboHeldBackBadge /> : null}
          </li>
        ))}
      </ul>
      {held ? (
        <p role="status" className="text-xs text-status-warning-text">
          {held}
        </p>
      ) : null}
    </div>
  )
}
