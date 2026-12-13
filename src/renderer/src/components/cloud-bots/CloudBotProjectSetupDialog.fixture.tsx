import { defineFixture } from '../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import type { Project } from '../../../../shared/project/project-types'
import {
  FIXTURE_NOW,
  sampleBuild,
  sampleEnvironment
} from '../cloud-environment/cloud-environment-fixture-data'
import { CloudBotProjectSetupDialog } from './CloudBotProjectSetupDialog'

const noop = (): void => {}
const REPO = { fullName: 'acme/web' }
const NEW_ENV = {
  ...sampleEnvironment,
  id: 'env_web000000000001',
  name: 'web',
  repos: [{ url: 'https://github.com/acme/web.git', defaultBranch: 'main' }],
  installScript: '',
  envVarNames: [],
  activeBuildId: null,
  revision: 1,
  createdAt: FIXTURE_NOW,
  updatedAt: FIXTURE_NOW
}
const FIRST_BUILD = sampleBuild({ id: 'bld_web1', number: 1, status: 'running', active: false })

/** Main's Cloud project and environment bridges, answering as a control plane would. */
function stubApis({ projects, createFails }: { projects: boolean; createFails?: boolean }): void {
  Reflect.set(window.api, 'orcaCloudProjects', {
    ...window.api.orcaCloudProjects,
    isAvailable: async () => projects,
    link: async () => ({
      ok: true,
      data: {
        state: 'linked',
        project: { id: NEW_ENV.id, name: 'Web app', repos: ['acme/web'] },
        canAdmin: true,
        sync: { state: 'in-sync' },
        localOnlyNames: []
      }
    })
  })
  Reflect.set(window.api, 'orcaCloudEnvironments', {
    ...window.api.orcaCloudEnvironments,
    isConfigured: async () => true,
    create: async () =>
      createFails
        ? {
            ok: false,
            error: {
              code: 'forbidden',
              reason: 'admin_required',
              message: 'Only team owners and admins can create cloud projects.'
            }
          }
        : { ok: true, data: { environment: NEW_ENV } },
    startBuild: async () => ({ ok: true, data: { build: FIRST_BUILD } }),
    get: async () => ({
      ok: true,
      data: { environment: NEW_ENV, builds: [FIRST_BUILD], canAdmin: true }
    }),
    staleness: async () => ({ ok: false, error: { code: 'unavailable', message: '' } }),
    watchBuild: async () => ({ ok: false, error: { code: 'unavailable', message: '' } }),
    unwatchBuild: async () => {},
    onBuildEvent: () => noop
  })
}

const dialog = () => (
  // The app root provides this; the environment editor confirms build switches through it.
  <ConfirmationDialogProvider>
    <CloudBotProjectSetupDialog
      open
      onOpenChange={noop}
      repo={REPO}
      baseBranch="main"
      onCreated={noop}
    />
  </ConfirmationDialogProvider>
)

async function clickButton(label: string): Promise<void> {
  // The dialog is portalled to the body, outside the fixture frame.
  await new Promise((resolve) => setTimeout(resolve, 200))
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (entry) => entry.textContent?.trim() === label
  )
  button?.click()
  await new Promise((resolve) => setTimeout(resolve, 600))
}

/** No desktop Project for the repo: one click makes the Cloud project, named after the repo. */
export const create = defineFixture({
  width: 860,
  setup: () => stubApis({ projects: false }),
  render: dialog
})

/** A desktop Project has this repo: it is turned on for Orca Cloud instead. */
export const linkProject = defineFixture({
  width: 860,
  setup: () => stubApis({ projects: true }),
  store: {
    projects: [
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the setup reads only these Project fields.
      {
        id: 'proj-web',
        displayName: 'Web app',
        sourceRepoIds: [],
        members: [
          {
            kind: 'git',
            gitRemoteIdentity: { remoteUrl: 'git@github.com:acme/web.git' }
          }
        ]
      } as unknown as Project
    ]
  },
  render: dialog
})

/** Refused: the error stays in the dialog; the New bot form underneath is untouched. */
export const createFailed = defineFixture({
  width: 860,
  setup: () => stubApis({ projects: false, createFails: true }),
  render: dialog,
  interact: () => clickButton('Create project')
})

/** Made: the project's environment editor, its first build running, and Back to the bot. */
export const created = defineFixture({
  width: 860,
  setup: () => stubApis({ projects: false }),
  render: dialog,
  interact: () => clickButton('Create project')
})
