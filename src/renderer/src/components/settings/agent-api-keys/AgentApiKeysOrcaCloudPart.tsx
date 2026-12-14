// Settings › Agent API keys, Orca Cloud part: the model keys Orca Cloud holds for agents, yours and your
// team's, each labelled with its scope. They were in Cloud secrets beside ordinary variables; one page per
// resource puts every agent key here (.context/cloud/specs/settings-scopes.md, S4). Values stay
// write-only: rows show a name and a hint, never a value.
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useOrcaCloudApiAvailable } from '@/hooks/useOrcaCloudApiAvailability'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useOrgRoster } from '../../billing/team/use-org-roster'
import { CloudAgentSetupDialog } from '../../cloud-agent-setup/CloudAgentSetupDialog'
import { SettingsGroupHeader } from '../section-layout/SettingsGroup'
import { SettingsSubsectionHeader } from '../form-controls/SettingsFormControls'
import { ScopedTitle } from '../host-scope/settings-scope-pill'
import { CloudSecretList, type CloudSecretPeople } from '../cloud-secrets/CloudSecretList'
import { filterCloudSecretList, isCloudAgentKey } from '../cloud-secrets/cloud-agent-key-names'
import {
  useCloudSecretList,
  useCloudSecretsEffective,
  type CloudSecretsApi
} from '../cloud-secrets/use-cloud-secrets'
import { AGENT_API_KEYS_ORCA_CLOUD_PART } from './agent-api-keys-anchors'

export function AgentApiKeysCloudScopeList({
  api,
  scope,
  canWrite,
  people,
  onSetUpAgent
}: {
  api: CloudSecretsApi
  scope: 'personal' | 'org'
  canWrite: boolean
  people: CloudSecretPeople
  onSetUpAgent: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const model = filterCloudSecretList(useCloudSecretList(api, scope, null), isCloudAgentKey)
  const team = scope === 'org'
  return (
    <div className="space-y-3">
      <SettingsSubsectionHeader
        title={
          <ScopedTitle
            title={
              team
                ? t('agentApiKeys.cloudPart.teamTitle', 'Your team’s keys')
                : t('agentApiKeys.cloudPart.youTitle', 'Your keys')
            }
            scope={{ kind: 'cloud', owner: team ? 'org' : 'you' }}
          />
        }
      />
      <CloudSecretList
        model={model}
        canWrite={canWrite}
        people={people}
        onSetUpAgent={onSetUpAgent}
        description={
          team
            ? t(
                'agentApiKeys.cloudPart.teamDescription',
                'Everyone on your team gets these in their cloud workspaces. Agents get a stand-in; the key never enters the sandbox.'
              )
            : t(
                'agentApiKeys.cloudPart.youDescription',
                'Only you get these, in cloud workspaces you haven’t shared. Yours win over the team’s.'
              )
        }
        emptyTitle={
          team
            ? t('agentApiKeys.cloudPart.teamEmpty', 'Your team shares no agent keys')
            : t('agentApiKeys.cloudPart.youEmpty', 'No agent keys in your Orca account')
        }
        emptyDetail={
          team && !canWrite
            ? t('agentApiKeys.cloudPart.teamEmptyMember', 'An owner or admin can share one.')
            : t(
                'agentApiKeys.cloudPart.emptyDetail',
                'Add a key or set up an agent. Keys saved above for every host are added here too.'
              )
        }
      />
    </div>
  )
}

function TeamPeople({
  orgId,
  viewerUserId,
  children
}: {
  orgId: string | null
  viewerUserId: string | null
  children: (people: CloudSecretPeople) => React.ReactNode
}): React.ReactNode {
  const roster = useOrgRoster(orgId)
  const members = orgId && roster.result?.status === 'ok' ? roster.result.roster.members : null
  const nameFor = useCallback(
    (userId: string) => {
      const member = members?.find((entry) => entry.userId === userId)
      return member ? (member.displayName ?? member.email) : null
    },
    [members]
  )
  return children({ viewerUserId, nameFor })
}

function OrcaCloudKeys({ api }: { api: CloudSecretsApi }): React.JSX.Element {
  const t = useTranslate()
  const [setupOpen, setSetupOpen] = useState(false)
  const [revision, setRevision] = useState(0)
  const { effective } = useCloudSecretsEffective(api, null)
  const caller = effective.status === 'ready' ? effective.value.caller : null
  const openSetup = (): void => setSetupOpen(true)
  return (
    <div className="space-y-8">
      <div className="flex justify-start">
        <Button variant="outline" size="sm" onClick={openSetup}>
          {t('cloudSecrets.setUpAgent', 'Set up an agent')}
        </Button>
      </div>
      <TeamPeople orgId={caller?.orgId ?? null} viewerUserId={caller?.userId ?? null}>
        {(people) => (
          // Remount after the setup dialog saves, so both lists read again.
          <div key={revision} className="space-y-8">
            <AgentApiKeysCloudScopeList
              api={api}
              scope="personal"
              canWrite
              people={people}
              onSetUpAgent={openSetup}
            />
            {caller?.orgId ? (
              <AgentApiKeysCloudScopeList
                api={api}
                scope="org"
                canWrite={caller.canWrite.org}
                people={people}
                onSetUpAgent={openSetup}
              />
            ) : null}
          </div>
        )}
      </TeamPeople>
      <CloudAgentSetupDialog
        open={setupOpen}
        onOpenChange={setSetupOpen}
        onSaved={() => setRevision((value) => value + 1)}
      />
    </div>
  )
}

/** Desktop, signed in, with Cloud secrets on for the account; otherwise nothing (the page is upstream's). */
export function AgentApiKeysOrcaCloudPart(): React.JSX.Element | null {
  const t = useTranslate()
  const cloud = useOrcaCloudApiAvailable()
  const connected = useAppStore((s) => s.orcaProfileAuthStatus?.state === 'connected')
  const api: CloudSecretsApi | undefined = window.api?.cloudSecrets
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    if (!api || !cloud || !connected) {
      setAvailable(false)
      return
    }
    let cancelled = false
    void api.status().then(
      (status) => !cancelled && setAvailable(status.available),
      () => !cancelled && setAvailable(false)
    )
    return () => {
      cancelled = true
    }
  }, [api, cloud, connected])
  if (!api || !available) {
    return null
  }
  return (
    // Upstream's group header for the part; each list below is a SettingsGroup (CloudSecretList).
    <section id={AGENT_API_KEYS_ORCA_CLOUD_PART} className="scroll-mt-8 space-y-4">
      <SettingsGroupHeader
        title={t('agentApiKeys.cloudPart.title', 'Orca Cloud')}
        description={t(
          'agentApiKeys.cloudPart.description',
          'Keys Orca Cloud gives agents in cloud workspaces, routines and bots. Write-only: you won’t see a value again after saving.'
        )}
      />
      <OrcaCloudKeys api={api} />
    </section>
  )
}
