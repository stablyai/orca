import type React from 'react'
import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { SettingsSegmentedControl } from '@/components/settings/form-controls/SettingsSegmentedControl'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import {
  readOrganisationEntry,
  type OrganisationDraft
} from '../../../../shared/quibo/organisation-entries'
import type { QuiboOnboardingOrg } from './quibo-onboarding-progress'
import { readFactorySettingValues, removeOrganisation } from './quibo-organisation-settings'
import { QuiboOrganisationForm } from './QuiboOrganisationForm'
import type { QuiboShellState } from './use-quibo-shell-state'
import { LOCAL_ID } from './use-quibo-physical-computers'

const SETUP_GUIDE =
  'https://github.com/omarjesusperezortiz/quibo/blob/main/docs/quibo/ENGINE-SETUP.md'

function ConnectedOrganisation({
  org,
  summary,
  missing,
  onRenamed,
  onRemoved
}: {
  org: QuiboOnboardingOrg
  summary: QuiboOrgSummary | null
  /** The computer answered and does not have it any more. */
  missing: boolean
  onRenamed: (name: string) => void
  onRemoved: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [editing, setEditing] = useState<OrganisationDraft | null>(null)
  const [error, setError] = useState(false)
  const local = org.computerId === LOCAL_ID
  const edit = async (): Promise<void> => {
    const values = await readFactorySettingValues()
    const entry = values && readOrganisationEntry(values.organisations, org.name)
    setError(!entry)
    setEditing(entry)
  }
  const remove = async (): Promise<void> => {
    const result = await removeOrganisation(org.name)
    setError(!result.ok)
    if (result.ok) {
      onRemoved()
    }
  }
  if (editing) {
    return (
      <QuiboOrganisationForm
        draft={editing}
        onChange={setEditing}
        replaces={org.name}
        onSaved={(name) => {
          setEditing(null)
          onRenamed(name)
        }}
        onCancel={() => setEditing(null)}
      />
    )
  }
  return (
    <div
      data-testid="quibo-onboarding-organisation"
      className="flex flex-col gap-3 rounded-lg border border-border bg-card px-4 py-3"
    >
      <div role="status" className="min-w-0">
        <p className="truncate text-sm font-semibold" title={org.name}>
          {org.name}
        </p>
        <p className="mt-0.5 text-xs break-words text-muted-foreground">
          {summary
            ? summary.online
              ? t('quibo.shell.onboarding.orgOnline', 'Connected. Its engine answers.')
              : t(
                  'quibo.shell.onboarding.orgOffline',
                  'Saved, but its engine does not answer yet. Check that it is running and that the details are right.'
                )
            : missing
              ? t(
                  'quibo.shell.onboarding.orgMissing',
                  'This organisation is no longer on that computer.'
                )
              : t('quibo.shell.engine.checking', 'Checking…')}
        </p>
        {summary && !summary.online && summary.error ? (
          <p className="mt-1 text-xs break-words text-muted-foreground">{summary.error}</p>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {t(
            'quibo.shell.onboarding.editUnavailable',
            'This organisation cannot be changed here. Use Settings > Plugins > Quibo Factory.'
          )}
        </p>
      ) : null}
      {local && summary && !summary.online ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => void edit()}>
            {t('quibo.shell.onboarding.changeDetails', 'Change details')}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => void remove()}>
            {t('quibo.shell.onboarding.removeConnection', 'Remove from this computer')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

/** The organisations of a paired computer, to continue with one of them. */
function PairedOrganisations({
  state,
  onUse
}: {
  state: QuiboShellState
  onUse: (name: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { activeComputer, orgs, orgsError, noOrganisation } = state
  const computer = activeComputer.label
  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-sm font-semibold">
        {t('quibo.shell.onboarding.orgsOf', 'Organisations on {{computer}}', { computer })}
      </h3>
      {orgsError ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="min-w-48 flex-1 text-xs text-muted-foreground">
            {orgsError}
          </p>
          <Button type="button" size="sm" variant="outline" onClick={() => void state.refreshAll()}>
            {t('quibo.shell.retry', 'Retry')}
          </Button>
        </div>
      ) : orgs.length > 0 ? (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {orgs.map((org) => (
            <li key={org.name} className="flex items-center gap-3 px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-[13px]" title={org.name}>
                {org.name}
              </span>
              <Button type="button" size="sm" variant="outline" onClick={() => onUse(org.name)}>
                {t('quibo.shell.onboarding.useOrganisation', 'Use')}
                <span className="sr-only">{org.name}</span>
              </Button>
            </li>
          ))}
        </ul>
      ) : noOrganisation ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'quibo.shell.onboarding.pairedEmpty',
            '{{computer}} has no organisation. To add one there, open Quibo on that computer.',
            { computer }
          )}
        </p>
      ) : (
        <DelayedLoadingStatus label={t('quibo.shell.engine.checking', 'Checking…')} />
      )}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="self-start"
        onClick={() => state.selectComputer(LOCAL_ID)}
      >
        {t('quibo.shell.onboarding.backToLocal', 'Back to this computer')}
      </Button>
    </div>
  )
}

export function QuiboOnboardingOrganisationStep({
  state,
  org,
  summary,
  missing,
  draft,
  onDraftChange,
  onOrg,
  onConnectComputer
}: {
  state: QuiboShellState
  org: QuiboOnboardingOrg | null
  summary: QuiboOrgSummary | null
  missing: boolean
  draft: OrganisationDraft
  onDraftChange: (draft: OrganisationDraft) => void
  onOrg: (org: QuiboOnboardingOrg | null) => void
  onConnectComputer: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [mode, setMode] = useState<'create' | 'join'>('create')
  const { activeComputer } = state
  if (org) {
    return (
      <ConnectedOrganisation
        key={org.name}
        org={org}
        summary={summary}
        missing={missing}
        onRenamed={(name) => onOrg({ ...org, name })}
        onRemoved={() => onOrg(null)}
      />
    )
  }
  if (!activeComputer.isLocal && !activeComputer.isAllMachines) {
    return (
      <PairedOrganisations
        state={state}
        onUse={(name) => onOrg({ name, computerId: activeComputer.id })}
      />
    )
  }
  const paired = state.computers.filter((entry) => !entry.isLocal && !entry.isAllMachines)
  return (
    <div className="flex flex-col gap-5">
      <SettingsSegmentedControl
        ariaLabel={t('quibo.shell.onboarding.orgMode', 'Create or join')}
        size="sm"
        value={mode}
        onChange={setMode}
        options={[
          { value: 'create', label: t('quibo.shell.onboarding.create', 'Create new') },
          { value: 'join', label: t('quibo.shell.onboarding.join', 'Join existing') }
        ]}
      />
      {mode === 'create' ? (
        <div className="flex flex-col items-start gap-3">
          <p className="text-[13px] text-muted-foreground">
            {t(
              'quibo.shell.onboarding.createIntro',
              'Quibo cannot create an organisation from this window yet. It is created when you set up its engine, with its own database and members. Follow the guide, then connect it below.'
            )}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => openAppHttpLink(SETUP_GUIDE, { destination: 'system' })}
          >
            <ExternalLink className="size-3.5" />
            {t('quibo.shell.onboarding.setupGuide', 'Open the engine setup guide')}
          </Button>
        </div>
      ) : (
        <p className="text-[13px] text-muted-foreground">
          {t(
            'quibo.shell.onboarding.joinIntro',
            'Ask an owner of the organisation for the engine address and a token of your own. Save the token in a file on this computer, then connect.'
          )}
        </p>
      )}
      <QuiboOrganisationForm
        draft={draft}
        onChange={onDraftChange}
        onSaved={(name) => onOrg({ name, computerId: LOCAL_ID })}
      />
      {mode === 'join' ? (
        <section className="flex flex-col gap-3 border-t border-border pt-4">
          <div>
            <h3 className="text-sm font-semibold">
              {t('quibo.shell.onboarding.pairedTitle', 'Already on another computer?')}
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t(
                'quibo.shell.onboarding.pairedHint',
                'Use the organisations of a computer that already runs Quibo. You need its access link.'
              )}
            </p>
          </div>
          {paired.length > 0 ? (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {paired.map((computer) => (
                <li key={computer.id} className="flex items-center gap-3 px-3 py-2">
                  <span className="min-w-0 flex-1 truncate text-[13px]">
                    {computer.label}
                    <span className="ml-2 text-xs text-muted-foreground">{computer.subtitle}</span>
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!computer.online}
                    onClick={() => state.selectComputer(computer.id)}
                  >
                    {t('quibo.shell.onboarding.showOrganisations', 'Show organisations')}
                    <span className="sr-only">{computer.label}</span>
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="self-start"
            onClick={onConnectComputer}
          >
            {t('quibo.shell.orgRail.connectComputer', 'Connect another computer…')}
          </Button>
        </section>
      ) : null}
    </div>
  )
}
