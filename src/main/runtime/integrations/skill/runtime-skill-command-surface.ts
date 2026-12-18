import '../../../../shared/git/admission/git-admission-state'
import '../../../crash-reporting/process-exits/main-process-lifecycle-identity'
import { join } from 'node:path'
import {
  assertAgentSkillSharingAllowed,
  isAgentSkillSharingEnabled
} from '../../../../shared/skills/sharing/agent-skill-sharing-gate'
import {
  AGENT_SKILL_BUNDLE_NAME_TAKEN_CODE,
  AGENT_SKILL_NOT_SHAREABLE_CODE,
  AGENT_SKILL_SHARING_BUSY_CODE,
  AgentSkillSharingError,
  type AgentSkillShareOperation,
  type AgentSkillShareRequest
} from '../../../../shared/skills/sharing/agent-skill-sharing-contract'
import type { DiscoveredSkill } from '../../../../shared/skills/discovery/skills'
import { SharingUnavailableOnHostError } from '../../../../shared/remote-runtime/host-status/sharing-unavailable-on-host'
import { SKILL_SHARE_NAME_TAKEN_ERROR } from '../../../../shared/skills/sharing/skill-sharing-contract'
import { selectDiscoveredSkills } from '../../../skills/sharing/agent-skill-selection'
import { SkillSharePreparationService } from '../../../skills/sharing/skill-share-preparation'
import { ensureActiveOrcaProfile } from '../../../orca-profiles/profile-index-store'
import { RuntimeSkillInstallQueries } from './runtime-skill-install-queries'
import type {
  RuntimeSkillCommandSurface,
  RuntimeSkillCommandHost
} from './runtime-skill-command-contract'
import type {
  SkillCloudOptions,
  SkillCloudPublishRequest
} from '../../../../shared/skills/sharing/skill-cloud-contract'
import type { SkillCloudService } from '../../../skills/cloud/skill-cloud-package-service'

export class RuntimeSkillCommands
  extends RuntimeSkillInstallQueries
  implements RuntimeSkillCommandSurface
{
  private skillCloudService: SkillCloudService | null = null
  private skillShareInProgress = false

  constructor(host: RuntimeSkillCommandHost) {
    super(host)
  }

  setSkillCloudService(service: SkillCloudService): void {
    this.skillCloudService = service
  }
  hasSkillCloudService(): boolean {
    return this.skillCloudService !== null
  }
  /** Called before discovery, so a busy host refuses before scanning skill folders. */
  assertAgentSkillSharingAllowed(): void {
    this.assertSharingSwitch()
    this.assertSkillShareIdle()
  }
  private assertSharingSwitch(): void {
    // A host with no sharing service must not blame the device setting it cannot change.
    this.requireCloud()
    assertAgentSkillSharingAllowed(() => isAgentSkillSharingEnabled(this.host.getSettings()))
  }
  private assertSkillShareIdle(): void {
    if (this.skillShareInProgress) {
      throw new AgentSkillSharingError(
        AGENT_SKILL_SHARING_BUSY_CODE,
        'Another agent skill bundle is being published. Wait for it to finish and try again.'
      )
    }
  }
  private activeCloudAccount(): string {
    const cloud = ensureActiveOrcaProfile(this.userDataPath()).profile.cloud
    return JSON.stringify([cloud?.userId, cloud?.cloudProfileId, cloud?.activeOrgId ?? ''])
  }
  private requireCloud(): SkillCloudService {
    if (!this.skillCloudService) {
      throw new SharingUnavailableOnHostError('skills')
    }
    return this.skillCloudService
  }
  async publishDiscoveredSkillsFromAgent(
    request: AgentSkillShareRequest,
    discoveredSkills: readonly DiscoveredSkill[],
    signal?: AbortSignal
  ): Promise<AgentSkillShareOperation> {
    this.assertAgentSkillSharingAllowed()
    this.skillShareInProgress = true
    try {
      const selected = selectDiscoveredSkills(discoveredSkills, request.skillSelectors)
      const cloud = this.requireCloud()
      // Each cloud call signs in on its own; a share must not finish under another account.
      const account = this.activeCloudAccount()
      const assertWritable = (): void => {
        this.assertSharingSwitch()
        if (this.activeCloudAccount() !== account) {
          throw new Error('The signed-in Orca account changed during the skill request.')
        }
      }
      const preparations = new SkillSharePreparationService(
        join(this.userDataPath(), 'agent-skill-share-operations'),
        {
          findOwnedPackageId: (name, input) => cloud.findOwnedPackageId(name, input),
          // Upload can outlast a switch or account change, so each public write rechecks.
          publishVersion: (input) => {
            assertWritable()
            return cloud.publishVersion(input)
          },
          createShare: (packageId, input) => {
            assertWritable()
            return cloud.createShare(packageId, input)
          }
        },
        { installStateDirectory: join(this.userDataPath(), 'skill-installs') }
      )
      let preparationId: string | null = null
      const cancel = () => {
        if (preparationId) {
          preparations.cancel(preparationId)
        }
      }
      signal?.addEventListener('abort', cancel, { once: true })
      try {
        if (signal?.aborted) {
          throw signal.reason ?? new Error('skill-share-cancelled')
        }
        const preview = await preparations
          .prepare({
            sources: selected.map((skill) => ({
              id: skill.name,
              sourceDirectory: skill.directoryPath
            })),
            bundleName: request.bundleName,
            description:
              selected.length === 1
                ? (selected[0].description ?? '')
                : `${selected.length} shared skills`
          })
          .catch((error: unknown) => {
            if (
              error instanceof Error &&
              ['skill-package-skill-name-required', 'skill-package-skill-name-invalid'].includes(
                error.message
              )
            ) {
              throw new AgentSkillSharingError(
                AGENT_SKILL_NOT_SHAREABLE_CODE,
                'A selected skill cannot be shared. Its SKILL.md must declare a lowercase name containing only letters, numbers, and hyphens.'
              )
            }
            throw error
          })
        preparationId = preview.preparationId
        if (signal?.aborted) {
          throw signal.reason ?? new Error('skill-share-cancelled')
        }
        assertWritable()
        const published = await preparations.publish({
          preparationId,
          releaseNotes: request.releaseNotes
        })
        return published.status === 'ok'
          ? {
              status: 'ok',
              value: {
                ...published.value,
                selectedSkills: selected.map(({ id, name, description }) => ({
                  id,
                  name,
                  description
                }))
              }
            }
          : published
      } catch (error) {
        if (error instanceof Error && error.message === SKILL_SHARE_NAME_TAKEN_ERROR) {
          throw new AgentSkillSharingError(
            AGENT_SKILL_BUNDLE_NAME_TAKEN_CODE,
            `The skill bundle name "${request.bundleName}" is already in use. Choose a different --bundle-name.`
          )
        }
        throw error
      } finally {
        signal?.removeEventListener('abort', cancel)
        await preparations.dispose()
      }
    } finally {
      this.skillShareInProgress = false
    }
  }

  publishSkillPackage(request: SkillCloudPublishRequest) {
    return this.requireCloud().publish(request)
  }

  publishSkillPackageVersion(request: SkillCloudPublishRequest) {
    return this.requireCloud().publishVersion(request)
  }
  findOwnedSkillPackageId(name: string, options: SkillCloudOptions) {
    return this.requireCloud().findOwnedPackageId(name, options)
  }
  createSkillPackageShare(
    packageId: string,
    request: SkillCloudOptions & { pinnedVersionId?: string; idempotencyKey?: string }
  ) {
    return this.requireCloud().createShare(packageId, request)
  }
  resolveSkillShare(shareId: string, options: SkillCloudOptions) {
    return this.requireCloud().resolveShare(shareId, options)
  }
  createSkillDownloadGrant(
    shareId: string,
    options: SkillCloudOptions & { versionId?: string; installTarget?: 'local' | 'remote' }
  ) {
    return this.requireCloud().createDownloadGrant(shareId, options)
  }
  createSkillPackageVersionDownloadGrant(
    packageId: string,
    versionId: string,
    options: SkillCloudOptions & { installTarget?: 'local' | 'remote' }
  ) {
    return this.requireCloud().createPackageVersionDownloadGrant(packageId, versionId, options)
  }
  getSkillPackage(packageId: string, options: SkillCloudOptions) {
    return this.requireCloud().getPackage(packageId, options)
  }
  listOwnedSkillShares(options: SkillCloudOptions) {
    return this.requireCloud().listOwnedShares(options)
  }
  revokeSkillShare(shareId: string, options: SkillCloudOptions) {
    return this.requireCloud().revokeShare(shareId, options)
  }
  deleteSkillPackage(packageId: string, options: SkillCloudOptions) {
    return this.requireCloud().deletePackage(packageId, options)
  }
}
