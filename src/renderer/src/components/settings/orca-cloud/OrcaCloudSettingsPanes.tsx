import { Fragment } from 'react'
import { InlineError } from '@/components/ui/inline-error'
import { Skeleton } from '@/components/ui/skeleton'
import { useOrcaAccountKey } from '@/hooks/use-orca-account-key'
import { useOrcaProfileAuthStatusRefresh } from '@/components/orca-profiles/use-orca-profile-auth-status-refresh'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import {
  CloudEnvironmentSection,
  useOrcaCloudEnvironmentsAvailability
} from '../../cloud-environment/CloudEnvironmentSection'
import { CloudSecretsSection } from '../cloud-secrets/CloudSecretsSection'
import { CloudPredictiveWakeSetting } from './CloudPredictiveWakeSetting'
import { OrcaCloudMcpServersPane } from './OrcaCloudMcpServersPane'
import { OrcaCloudLocalCommandsPane } from './OrcaCloudLocalCommandsPane'
import { OrcaCloudSkillsPane } from './cloud-skills/OrcaCloudSkillsPane'
import { TeamWorkspacesSettings } from '../cloud-workspaces/TeamWorkspacesSettings'
import { OrcaCloudSignedOutNotice } from './OrcaCloudSignedOutNotice'
import type { OrcaCloudSignedOutScope } from './orca-cloud-signed-out-scope'

type OrcaCloudAccount = {
  orgId: string | null
  orgName: string | null
  userId: string | null
  billing: boolean
  sandbox: boolean
}

/** Every Orca Cloud pane needs the account: show sign-in instead of an empty or failing pane. */
function OrcaCloudAccountGate({
  scope,
  children
}: {
  /** Which page this gates: the signed-out row names what it shows once signed in. */
  scope: OrcaCloudSignedOutScope
  children: (account: OrcaCloudAccount) => React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const authStatus = useAppStore((s) => s.orcaProfileAuthStatus)
  // Team-scoped panes remount on a team switch so none of them shows the previous team's data.
  const accountKey = useOrcaAccountKey()
  useOrcaProfileAuthStatusRefresh()
  if (!authStatus) {
    return (
      <div className="space-y-3" aria-busy>
        <span className="sr-only">
          {t('auto.components.settings.orcaAccount.checking', 'Checking account status…')}
        </span>
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-16 w-full" />
      </div>
    )
  }
  if (authStatus.state !== 'connected') {
    return <OrcaCloudSignedOutNotice scope={scope} />
  }
  return (
    <Fragment key={accountKey}>
      {children({
        orgId: authStatus.cloud?.activeOrgId ?? null,
        orgName: authStatus.cloud?.activeOrgName ?? null,
        userId: authStatus.cloud?.userId ?? null,
        billing: authStatus.capabilities?.flags?.billing === true,
        sandbox: authStatus.capabilities?.flags?.sandbox === true
      })}
    </Fragment>
  )
}

/** Settings › Workspaces (team owners and admins): every team cloud workspace, to manage. */
export function OrcaCloudWorkspacesPane(): React.JSX.Element {
  return (
    <OrcaCloudAccountGate scope="workspaces">
      {(account) => <TeamWorkspacesSettings orgId={account.orgId} />}
    </OrcaCloudAccountGate>
  )
}

export function OrcaCloudSecretsPane(): React.JSX.Element {
  return (
    <OrcaCloudAccountGate scope="secrets">
      {(account) => <CloudSecretsSection orgId={account.orgId} />}
    </OrcaCloudAccountGate>
  )
}

export function OrcaCloudEnvironmentsPane(): React.JSX.Element {
  const t = useTranslate()
  const configured = useOrcaCloudEnvironmentsAvailability()
  return (
    <OrcaCloudAccountGate scope="environments">
      {(account) => (
        <div className="space-y-8">
          {configured === null ? (
            <Skeleton className="h-24 w-full" />
          ) : configured ? (
            <CloudEnvironmentSection orgId={account.orgId} viewerUserId={account.userId} />
          ) : (
            <InlineError
              tone="neutral"
              title={t(
                'settings.orcaCloud.environments.unavailable',
                'Cloud environments aren’t available for this account yet.'
              )}
            />
          )}
          {account.sandbox ? <CloudPredictiveWakeSetting /> : null}
        </div>
      )}
    </OrcaCloudAccountGate>
  )
}

export function OrcaCloudMcpPane(): React.JSX.Element {
  return (
    <OrcaCloudAccountGate scope="mcp">{() => <OrcaCloudMcpServersPane />}</OrcaCloudAccountGate>
  )
}

export function OrcaCloudLocalCommandsSettingsPane(): React.JSX.Element {
  return (
    <OrcaCloudAccountGate scope="local-commands">
      {() => <OrcaCloudLocalCommandsPane />}
    </OrcaCloudAccountGate>
  )
}

export function OrcaCloudSkillsSyncPane(): React.JSX.Element {
  return <OrcaCloudAccountGate scope="skills">{() => <OrcaCloudSkillsPane />}</OrcaCloudAccountGate>
}
