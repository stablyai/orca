import { useId, useState } from 'react'
import { FolderPlus, Info } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { CloudSecretScope } from '../../../../../shared/cloud-secrets/cloud-secrets-wire'
import { Button } from '../../ui/button'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../ui/tabs'
import { CloudEmptyState } from '../orca-cloud/CloudEmptyState'
import { cloudSecretScopeLabel } from './cloud-secrets-copy'
import { CloudSecretList, type CloudSecretPeople } from './CloudSecretList'
import { CloudSecretsEffectiveView } from './CloudSecretsEffectiveView'
import { CloudSecretsProjectLinks } from './CloudSecretsProjectLinks'
import {
  useCloudSecretList,
  useCloudSecretsEffective,
  type CloudSecretsApi
} from './use-cloud-secrets'

export type CloudSecretRepoChoice = {
  /** `github.com/owner/name`, what the control plane keys repo secrets by. */
  key: string
  label: string
}

type Tab = CloudSecretScope | 'effective'
const NO_REPO = '__none__'

function RepoPicker({
  repos,
  value,
  onChange,
  allowNone
}: {
  repos: readonly CloudSecretRepoChoice[]
  value: string | null
  onChange: (repo: string | null) => void
  allowNone: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  return (
    <div className="flex items-center gap-2">
      <Label htmlFor={id} variant="settings" className="shrink-0">
        {t('cloudSecrets.repo.projectLabel', 'Project')}
      </Label>
      <Select
        value={value ?? NO_REPO}
        onValueChange={(next) => onChange(next === NO_REPO ? null : next)}
      >
        <SelectTrigger id={id} size="sm" className="w-64">
          <SelectValue placeholder={t('cloudSecrets.repo.chooseProject', 'Choose a project')} />
        </SelectTrigger>
        <SelectContent>
          {allowNone ? (
            <SelectItem value={NO_REPO}>
              {t('cloudSecrets.repo.noProject', 'No project')}
            </SelectItem>
          ) : null}
          {repos.map((repo) => (
            <SelectItem key={repo.key} value={repo.key}>
              {repo.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function ReadOnlyNotice({ text }: { text: string }): React.JSX.Element {
  return (
    <div className="flex items-start gap-2 rounded-md bg-muted/40 px-3 py-2 text-xs leading-5 text-muted-foreground">
      <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <p>{text}</p>
    </div>
  )
}

function ScopeTab({
  api,
  scope,
  repo,
  canWrite,
  people,
  readOnlyNotice,
  description,
  emptyTitle,
  emptyDetail,
  onSetUpAgent,
  emptyAction
}: {
  api: CloudSecretsApi
  scope: CloudSecretScope
  repo: string | null
  canWrite: boolean
  people: CloudSecretPeople
  readOnlyNotice: string | null
  description: string
  emptyTitle: string
  emptyDetail: string
  onSetUpAgent?: () => void
  emptyAction?: React.ReactNode
}): React.JSX.Element {
  const model = useCloudSecretList(api, scope, repo)
  return (
    <div className="space-y-3">
      {!canWrite && readOnlyNotice ? <ReadOnlyNotice text={readOnlyNotice} /> : null}
      <CloudSecretList
        // A different repo is a different list: drop any half-typed form with it.
        key={`${scope}:${repo ?? ''}`}
        model={model}
        canWrite={canWrite}
        people={people}
        emptyTitle={emptyTitle}
        emptyDetail={emptyDetail}
        description={description}
        emptyAction={emptyAction}
        onSetUpAgent={onSetUpAgent}
      />
    </div>
  )
}

type WorkspaceMode = 'private' | 'shared'

function WorkspacePicker({
  value,
  onChange
}: {
  value: WorkspaceMode
  onChange: (mode: WorkspaceMode) => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  return (
    <div className="flex items-center gap-2">
      <Label htmlFor={id} variant="settings" className="shrink-0">
        {t('cloudSecrets.effective.workspaceLabel', 'Workspace')}
      </Label>
      <Select
        value={value}
        onValueChange={(next) => (next === 'private' || next === 'shared') && onChange(next)}
      >
        <SelectTrigger id={id} size="sm" className="w-52">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="private">
            {t('cloudSecrets.effective.workspacePrivate', 'Not shared')}
          </SelectItem>
          <SelectItem value="shared">
            {t('cloudSecrets.effective.workspaceShared', 'Shared with your team')}
          </SelectItem>
        </SelectContent>
      </Select>
    </div>
  )
}

function EffectiveTab({
  api,
  repo,
  mode,
  inTeam
}: {
  api: CloudSecretsApi
  repo: string | null
  mode: WorkspaceMode
  /** Only team accounts share workspaces, so only they need the shared-workspace note. */
  inTeam: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { effective, reload } = useCloudSecretsEffective(api, repo, mode === 'shared')
  // A shared workspace gets no personal secrets. Say so where a personal value would matter.
  const personalInPlay =
    effective.status === 'ready' &&
    effective.value.secrets.some(
      (secret) =>
        secret.scope === 'personal' || secret.shadowed.some((entry) => entry.scope === 'personal')
    )
  const note =
    mode === 'shared'
      ? t(
          'cloudSecrets.effective.sharedNote',
          'Workspaces shared with your team don’t get personal secrets, so only shared and repository values are listed.'
        )
      : inTeam && personalInPlay
        ? t(
            'cloudSecrets.effective.privateNoteTeam',
            'Personal values apply only to workspaces you haven’t shared. Once you share one, it gets only team and project values.'
          )
        : null
  return (
    <div className="space-y-3">
      {note ? <ReadOnlyNotice text={note} /> : null}
      <CloudSecretsEffectiveView effective={effective} onRetry={reload} />
    </div>
  )
}

/** Orca Cloud secrets by scope, plus which scope wins. Values are write-only. */
export function CloudSecretsPane({
  api,
  repos,
  people,
  onSetUpAgent,
  onAddProject,
  initialTab = 'personal',
  initialWorkspaceMode = 'private'
}: {
  api: CloudSecretsApi
  repos: readonly CloudSecretRepoChoice[]
  people: Omit<CloudSecretPeople, 'viewerUserId'>
  onSetUpAgent?: () => void
  /** Opens the app's Add project flow, the way to get a GitHub repository here. */
  onAddProject?: () => void
  initialTab?: Tab
  /** Fixtures: start the effective view on a shared workspace. */
  initialWorkspaceMode?: WorkspaceMode
}): React.JSX.Element {
  const t = useTranslate()
  const [tab, setTab] = useState<Tab>(initialTab)
  // Undefined until the user picks, so a repo list that loads after mount still preselects its first entry.
  const [pickedRepo, setRepo] = useState<string | null | undefined>(undefined)
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>(initialWorkspaceMode)
  const repo = pickedRepo === undefined ? (repos[0]?.key ?? null) : pickedRepo
  const repoTabRepo = repo ?? repos[0]?.key ?? null
  const { effective: callerView } = useCloudSecretsEffective(api, null)
  const caller = callerView.status === 'ready' ? callerView.value.caller : null
  // Until the caller is known, keep the Shared tab so the tab row does not shift when it loads.
  const inTeam = callerView.status === 'loading' || (caller !== null && caller.orgId !== null)
  // Known team member: personal accounts have no teammates to share a workspace with.
  const teamCaller = caller !== null && caller.orgId !== null
  const withViewer: CloudSecretPeople = { ...people, viewerUserId: caller?.userId ?? null }
  const adminNotice = t(
    'cloudSecrets.readOnly.team',
    'Ask an owner or admin to change team secrets.'
  )

  return (
    // Settings › Orca Cloud › Cloud secrets owns the title and the edge-swap description line.
    <div className="space-y-4">
      <Tabs
        value={tab}
        onValueChange={(next) => {
          if (next === 'personal' || next === 'org' || next === 'repo' || next === 'effective') {
            setTab(next)
          }
        }}
      >
        <TabsList size="sm">
          <TabsTrigger value="personal">{cloudSecretScopeLabel('personal', t)}</TabsTrigger>
          {inTeam ? <TabsTrigger value="org">{cloudSecretScopeLabel('org', t)}</TabsTrigger> : null}
          <TabsTrigger value="repo">{cloudSecretScopeLabel('repo', t)}</TabsTrigger>
          <TabsTrigger value="effective">
            {t('cloudSecrets.tab.effective', 'What workspaces get')}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="personal">
          <div className="pt-2">
            <ScopeTab
              api={api}
              scope="personal"
              repo={null}
              canWrite
              people={withViewer}
              readOnlyNotice={null}
              onSetUpAgent={onSetUpAgent}
              emptyAction={
                onSetUpAgent ? (
                  <Button variant="outline" size="sm" onClick={onSetUpAgent}>
                    {t('cloudSecrets.setUpAgent', 'Set up an agent')}
                  </Button>
                ) : null
              }
              description={t(
                'cloudSecrets.personal.descriptionUnshared',
                'Only you get these, in cloud workspaces you haven’t shared. Shared workspaces don’t get them.'
              )}
              emptyTitle={t('cloudSecrets.personal.emptyTitle', 'No personal secrets yet')}
              emptyDetail={t(
                'cloudSecrets.personal.emptyDetail',
                'Add one or paste a .env file. New terminals and agents in your cloud workspaces get them as environment variables.'
              )}
            />
          </div>
        </TabsContent>

        {inTeam ? (
          <TabsContent value="org">
            <div className="pt-2">
              <ScopeTab
                api={api}
                scope="org"
                repo={null}
                canWrite={caller?.canWrite.org === true}
                people={withViewer}
                readOnlyNotice={adminNotice}
                onSetUpAgent={onSetUpAgent}
                emptyAction={
                  caller?.canWrite.org && onSetUpAgent ? (
                    <Button variant="outline" size="sm" onClick={onSetUpAgent}>
                      {t('cloudSecrets.setUpAgent', 'Set up an agent')}
                    </Button>
                  ) : null
                }
                description={t(
                  'cloudSecrets.org.description',
                  'Everyone on your team gets these in their Orca Cloud workspaces.'
                )}
                emptyTitle={t('cloudSecrets.org.emptyTitle', 'Your team shares no secrets yet')}
                emptyDetail={
                  caller?.canWrite.org
                    ? t(
                        'cloudSecrets.org.emptyDetailAdmin',
                        'Share an agent key here and every teammate’s Claude or Codex works with no setup.'
                      )
                    : t(
                        'cloudSecrets.org.emptyDetailMember',
                        'An owner or admin can share agent keys and variables with the whole team.'
                      )
                }
              />
            </div>
          </TabsContent>
        ) : null}

        <TabsContent value="repo">
          <div className="space-y-5 pt-2">
            <CloudSecretsProjectLinks />
            {repos.length === 0 ? (
              <div className="rounded-md border border-border/60">
                <CloudEmptyState
                  icon={FolderPlus}
                  title={t('cloudSecrets.repo.noProjectsTitle', 'No projects on GitHub yet')}
                  description={t(
                    'cloudSecrets.repo.noProjectsDetail',
                    'Project secrets follow the project’s GitHub repository. Add a project with a GitHub remote to set them.'
                  )}
                  action={
                    onAddProject ? (
                      <Button variant="outline" size="sm" onClick={onAddProject}>
                        {t('cloudSecrets.repo.addProject', 'Add project')}
                      </Button>
                    ) : null
                  }
                />
              </div>
            ) : (
              <>
                <RepoPicker
                  repos={repos}
                  value={repoTabRepo}
                  onChange={setRepo}
                  allowNone={false}
                />
                {repoTabRepo ? (
                  <ScopeTab
                    api={api}
                    scope="repo"
                    repo={repoTabRepo}
                    canWrite={caller?.canWrite.repo === true}
                    onSetUpAgent={onSetUpAgent}
                    people={withViewer}
                    readOnlyNotice={t(
                      'cloudSecrets.readOnly.project',
                      'Ask an owner or admin to change this project’s secrets.'
                    )}
                    description={t(
                      'cloudSecrets.repo.savedPerRepository',
                      'Saved per repository before projects ran on Orca Cloud. Its cloud workspaces still get these, for whoever starts them.'
                    )}
                    emptyTitle={t(
                      'cloudSecrets.repo.projectEmptyTitle',
                      'No secrets for this project'
                    )}
                    emptyDetail={t(
                      'cloudSecrets.repo.emptyDetail',
                      'Add the variables this project needs to run, such as DATABASE_URL, or paste its .env file.'
                    )}
                  />
                ) : null}
              </>
            )}
          </div>
        </TabsContent>

        <TabsContent value="effective">
          <div className="space-y-3 pt-2">
            <p className="text-xs leading-5 text-muted-foreground">
              {t(
                'cloudSecrets.effective.description',
                'What a new cloud workspace gets, and which scope each value comes from.'
              )}
            </p>
            {repos.length > 0 || teamCaller ? (
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                {repos.length > 0 ? (
                  <RepoPicker repos={repos} value={repo} onChange={setRepo} allowNone />
                ) : null}
                {teamCaller ? (
                  <WorkspacePicker value={workspaceMode} onChange={setWorkspaceMode} />
                ) : null}
              </div>
            ) : null}
            <EffectiveTab
              api={api}
              repo={repo}
              mode={teamCaller ? workspaceMode : 'private'}
              inTeam={teamCaller}
            />
          </div>
        </TabsContent>
      </Tabs>
    </div>
  )
}
