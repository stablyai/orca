// Skills › Install shared skill › a failed install into Ubuntu's own host, then the distro stops.
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { WslHostConnectionState } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { SkillCloudVersion } from '#shared/skills/sharing/skill-cloud-contract'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SkillInstallDialog } from './SkillInstallDialog'

const HOST = 'ubuntu-host'
const DIGEST = 'a'.repeat(64)
const CREATED = '2026-08-16T00:00:00.000Z'
const IDS = { packageId: 'pkg_demo', versionId: 'ver_demo' }
const FILES = [
  {
    path: 'SKILL.md',
    size: 1024,
    executable: false,
    classification: 'text' as const,
    sha256: DIGEST,
    identitySha256: DIGEST
  }
]
const FAILED_PLACEMENT = {
  provider: 'codex',
  path: '/home/me/.codex/skills/release-notes',
  topology: 'provider-alias',
  status: 'failed',
  errorCategory: 'write-failed'
} as const

const hostStatus = (state: WslHostConnectionState): Pick<AppState, 'wslHostStatuses'> => ({
  wslHostStatuses: {
    [HOST]: { environmentId: HOST, distro: 'Ubuntu', state, detail: null }
  }
})

function version(bundle: boolean): SkillCloudVersion {
  const common = { ...IDS, description: 'Drafts release notes.', createdAt: CREATED }
  const skill = (name: string) => ({
    id: name,
    name,
    description: common.description,
    digest: DIGEST,
    files: FILES
  })
  return {
    ...common,
    name: bundle ? 'team-skills' : 'release-notes',
    packageDigest: DIGEST,
    archiveSha256: DIGEST,
    compressedBytes: 4_000,
    releaseNotes: '',
    manifest: bundle
      ? {
          ...common,
          schemaVersion: 1,
          bundleName: 'team-skills',
          bundleDigest: DIGEST,
          skills: [skill('release-notes'), skill('writing-guidelines')]
        }
      : {
          ...common,
          schemaVersion: 1,
          name: 'release-notes',
          files: FILES,
          packageDigest: DIGEST
        }
  }
}

function stubSkills(bundle: boolean): void {
  const base = { operationId: 'op', packageDigest: DIGEST }
  Object.assign(window.api.runtimeEnvironments, { wslHosts: {} })
  Object.assign(window.api.skills, {
    listWslDistros: async () => ['Ubuntu'],
    onInstallProgress: () => () => undefined,
    resolveShare: async (id: string) => ({
      status: 'ok',
      value: { id, version: version(bundle) }
    }),
    previewInstall: async () => ({ status: 'ok', value: { currentState: 'missing' } }),
    previewBundleInstall: async ({ selectedSkills }: { selectedSkills: object[] }) => ({
      status: 'ok',
      value: { skills: selectedSkills.map((skill) => ({ ...skill, currentState: 'missing' })) }
    }),
    installShare: async () => ({
      status: 'ok',
      value: { ...base, status: 'partial', name: 'release-notes', placements: [FAILED_PLACEMENT] }
    }),
    installBundleShare: async () => ({
      status: 'ok',
      value: {
        ...base,
        ...IDS,
        bundleDigest: DIGEST,
        status: 'partial',
        skills: ['release-notes', 'writing-guidelines'].map((name, index) => ({
          skillId: name,
          name,
          digest: DIGEST,
          status: index ? 'installed' : 'failed',
          placements: index ? [] : [FAILED_PLACEMENT]
        }))
      }
    })
  })
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function click(label: RegExp): Promise<void> {
  const button = [...document.querySelectorAll('button')].find((candidate) =>
    label.test(candidate.textContent ?? '')
  )
  if (!button || button.disabled) {
    throw new Error(`No enabled button for ${label}`)
  }
  button.click()
  await wait(200)
}

async function chooseUbuntu(): Promise<void> {
  const press = (target: Element | null | undefined, key: string): boolean | undefined =>
    target?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  press(document.querySelector('button[id$="-execution"]'), 'ArrowDown')
  await wait(150)
  const option = [...document.querySelectorAll<HTMLElement>('[role=option]')].at(-1)
  option?.focus()
  press(option, 'Enter')
  await wait(300)
}

const retry = (bundle: boolean) =>
  defineFixture({
    width: 640,
    store: {
      runtimeEnvironments: [
        {
          id: HOST,
          name: 'Ubuntu',
          createdAt: 1,
          updatedAt: 1,
          lastUsedAt: null,
          runtimeId: null,
          endpoints: [],
          preferredEndpointId: '',
          orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 1 }
        }
      ],
      ...hostStatus('ready'),
      settings: { ...getDefaultSettings('/home/me'), experimentalWslHosts: true }
    },
    setup: () => stubSkills(bundle),
    interact: async () => {
      await wait(300)
      await chooseUbuntu()
      await click(/^Install/)
      useAppStore.setState(hostStatus('distro-stopped'))
      await wait(200)
    },
    render: () => (
      <div className="h-[640px]">
        <SkillInstallDialog
          open
          onOpenChange={() => undefined}
          initialLink="https://app.orca.dev/skills/share/demo-share"
        />
      </div>
    )
  })

export const singleStopped = retry(false)
export const bundleStopped = retry(true)
