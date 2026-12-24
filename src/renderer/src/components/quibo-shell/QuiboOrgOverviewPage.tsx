import type React from 'react'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import { QuiboOrgAutoStart } from './QuiboOrgAutoStart'
import { QuiboOrgRunAgents } from './QuiboOrgRunAgents'
import { QuiboOrgSignOut } from './QuiboOrgSignOut'
import { computerDotClass } from './quibo-computer-connection'
import { formatComputerName } from './QuiboTopBar'
import type { QuiboPipelineComputer } from './quibo-pipeline-computers'
import type { QuiboOrgFacts } from './use-quibo-org-facts'
import type { QuiboSignOut } from './use-quibo-sign-out'

export function QuiboOrgPageRow({
  label,
  children
}: {
  label: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div data-settings-row="" className="flex flex-wrap items-baseline gap-x-6 gap-y-1 py-3">
      <dt className="w-44 shrink-0 text-sm font-medium">{label}</dt>
      <dd className="min-w-0 flex-1 basis-56 text-settings-detail text-muted-foreground wrap-anywhere">
        {children}
      </dd>
    </div>
  )
}

function actorLabel(kind: string | null, t: Translate): string | null {
  if (kind === 'person') {
    return t('quibo.shell.orgPages.actorPerson', 'A person')
  }
  if (kind === 'machine') {
    return t('quibo.shell.orgPages.actorMachine', 'A computer')
  }
  return kind === 'engine' ? t('quibo.shell.orgPages.actorEngine', 'The engine itself') : kind
}

export type QuiboOrgOverviewPageProps = {
  org: QuiboOrgSummary
  entry: QuiboPipelineComputer
  facts: QuiboOrgFacts
  signOut: QuiboSignOut
}

export function QuiboOrgOverviewPage({
  org,
  entry,
  facts: { directory, accounts },
  signOut
}: QuiboOrgOverviewPageProps): React.JSX.Element {
  const t = useTranslate()
  const computer = formatComputerName(entry.name)
  const { snapshot } = entry
  const identity = (directory?.status === 'ready' ? directory.identity : null) ?? {
    name: null,
    kind: snapshot?.actorKind ?? null,
    role: snapshot?.actorRole ?? null
  }
  const signedInAs = [identity.name ?? actorLabel(identity.kind, t), identity.role]
    .filter(Boolean)
    .join(' · ')
  const online = entry.state === 'ready'
  const problem =
    entry.error || (online && directory?.status === 'unavailable' ? directory.error : null)
  const activeAccounts = [
    { provider: 'Claude', email: accounts?.claude },
    { provider: 'Codex', email: accounts?.codex }
  ].filter(({ email }) => email)
  return (
    <>
      <SettingsGroup>
        <dl>
          <QuiboOrgPageRow label={t('quibo.shell.orgPages.name', 'Name')}>
            {org.name}
          </QuiboOrgPageRow>
          <QuiboOrgPageRow label={t('quibo.shell.orgPages.engineAddress', 'Engine address')}>
            <span className="font-mono text-xs">{org.engineUrl}</span>
          </QuiboOrgPageRow>
          <QuiboOrgPageRow label={t('quibo.shell.orgPages.engineState', 'Engine')}>
            <span className="inline-flex items-center gap-2">
              <span
                className={`size-2 shrink-0 rounded-full ${computerDotClass(
                  online ? 'connected' : entry.state === 'loading' ? 'connecting' : 'offline'
                )}`}
              />
              {online
                ? t('quibo.shell.engine.online', 'Engine online')
                : entry.state === 'loading'
                  ? t('quibo.shell.engine.checking', 'Checking…')
                  : t('quibo.shell.engine.offline', 'Engine offline')}
            </span>
            {problem ? <p className="mt-1 text-xs">{problem}</p> : null}
          </QuiboOrgPageRow>
          <QuiboOrgPageRow label={t('quibo.shell.orgPages.computer', 'Read from')}>
            {computer}
          </QuiboOrgPageRow>
          <QuiboOrgPageRow label={t('quibo.shell.orgPages.signedInAs', 'Signed in as')}>
            {signedInAs || t('quibo.shell.orgPages.notKnown', 'Not known')}
          </QuiboOrgPageRow>
          {activeAccounts.length > 0 ? (
            <QuiboOrgPageRow label={t('quibo.shell.orgPages.aiAccount', 'AI account')}>
              {activeAccounts.map(({ provider, email }) => (
                <div key={provider}>
                  {provider}: {email}
                </div>
              ))}
              <p className="mt-1 text-xs">
                {t(
                  'quibo.shell.orgPages.aiAccountHint',
                  '{{computer}} uses it for every organisation.',
                  { computer }
                )}
              </p>
            </QuiboOrgPageRow>
          ) : null}
        </dl>
      </SettingsGroup>
      <QuiboOrgAutoStart key={entry.computer.id} org={org} entry={entry} />
      <QuiboOrgRunAgents key={`run-agents:${entry.computer.id}`} org={org} entry={entry} />
      {online && directory?.status === 'needs-update' ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t(
            'quibo.shell.orgPages.needsUpdate',
            'Quibo on {{computer}} is too old to list members and workflows. Update it to see them.',
            { computer }
          )}
        </p>
      ) : null}
      <QuiboOrgSignOut signOut={signOut} />
    </>
  )
}
