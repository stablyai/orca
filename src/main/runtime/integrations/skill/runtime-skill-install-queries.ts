import { dirname, join } from 'node:path'
import { detectInstalledAgentsWithShellPathHydration } from '../../../preflight/installed-agent-detection'
import { listManagedSkillInstalls } from '../../../skills/transaction-state/skill-install-provenance'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-path-blocked-distro'
import { recheckHeldWslDistros } from '../../../wsl/filesystem/wsl-stopped-distro-hold'
import {
  assertWindowsOwnsWslSkill,
  settleSkillReceiptsWithHosts
} from '../../../skills/host-takeover/wsl-host-skill-takeover'
import { WslSkillInstallFilesystem } from '../../../skills/filesystem/skill-wsl-install-filesystem'
import { nativeSkillInstallFilesystem } from '../../../skills/filesystem/skill-install-filesystem'
import {
  previewSharedSkillBundleInstall,
  previewSharedSkillInstall
} from '../../../skills/install/skill-install-preview'
import { removeSharedSkillInstall } from '../../../skills/managed-remove/skill-managed-remove-request'
import type { SkillBundleInstallPreviewRequest } from '#shared/skills/installation/skill-bundle-install-contract'
import type {
  SkillInstallPreviewRequest,
  SkillInstallRequest,
  SkillRemoveRequest,
  ManagedSkillInstall
} from '#shared/skills/installation/skill-install-contract'
import type {
  SkillUploadBeginRequest,
  SkillUploadChunkRequest
} from '#shared/skills/sharing/skill-upload-session-contract'
import {
  RuntimeSkillInstallCommands,
  SKILL_SSH_UNAVAILABLE
} from './runtime-skill-install-commands'
import {
  isSkillSshDestination,
  resolveSkillDiscoveryProviderRoots
} from './runtime-skill-install-authority'

export class RuntimeSkillInstallQueries extends RuntimeSkillInstallCommands {
  async previewSharedSkillInstallRequest(request: SkillInstallPreviewRequest) {
    await this.refuseSshDestination(request.destination)
    await this.host.skillTransactionRecovery
    return previewSharedSkillInstall(request, {
      authority: this.authority(),
      stateDirectory: this.userDataPath(),
      detectProviders: detectInstalledAgentsWithShellPathHydration,
      resolveProviderRootOverrides: (destination) => this.roots(destination)
    })
  }
  async previewSharedSkillBundleInstallRequest(request: SkillBundleInstallPreviewRequest) {
    await this.refuseSshDestination(request.destination)
    await this.host.skillTransactionRecovery
    return previewSharedSkillBundleInstall(request, {
      authority: this.authority(),
      stateDirectory: this.userDataPath(),
      detectProviders: detectInstalledAgentsWithShellPathHydration,
      resolveProviderRootOverrides: (destination) => this.roots(destination)
    })
  }
  async removeSharedSkillInstallRequest(request: SkillRemoveRequest) {
    await this.refuseSshDestination(request.destination)
    await this.host.skillTransactionRecovery
    const { destination } = request
    if (destination.scope === 'global' && destination.executionTarget?.kind === 'wsl') {
      await assertWindowsOwnsWslSkill(
        join(this.userDataPath(), 'skill-installs'),
        this.host.getSettings(),
        destination.executionTarget.distro,
        request.name
      )
    }
    return removeSharedSkillInstall(request, {
      authority: this.authority(),
      stateDirectory: this.userDataPath(),
      detectProviders: detectInstalledAgentsWithShellPathHydration,
      resolveProviderRootOverrides: (destination) => this.roots(destination)
    })
  }
  async listManagedSkillInstalls(connectionId?: string): Promise<ManagedSkillInstall[]> {
    if (connectionId) {
      throw new Error(SKILL_SSH_UNAVAILABLE)
    }
    await this.host.skillTransactionRecovery
    // A person opened Manage installs or Share: see a distro started outside Orca. One running list,
    // and only while a "stopped" answer is held; it starts nothing.
    await recheckHeldWslDistros()
    await settleSkillReceiptsWithHosts(
      join(this.userDataPath(), 'skill-installs'),
      this.host.getSettings()
    )
    const runtimeId = this.host.getRuntimeId()
    // Overlap independent receipt walk and workspace resolution; fleet resolution may require an SSH scan round trip.
    const [installs, worktrees] = await Promise.all([
      listManagedSkillInstalls(join(this.userDataPath(), 'skill-installs'), {
        // Listing is no user start: reading a stopped distro's files would boot it. By path alone,
        // since a skill on a Windows drive is read without its project's distro.
        uncheckedReceipt: async (receipt) => {
          const blocked = await blockedWslDistroForPath(receipt.canonicalPath)
          return blocked
            ? { distro: blocked.distro, stopped: blocked.state === 'stopped' }
            : undefined
        },
        observeReceipt: async (receipt) =>
          receipt.wslDistro
            ? new WslSkillInstallFilesystem(receipt.wslDistro, [
                dirname(receipt.canonicalPath)
              ]).observeSkill(receipt.canonicalPath, receipt.fileModes)
            : nativeSkillInstallFilesystem.observeSkill(receipt.canonicalPath, receipt.fileModes)
      }),
      this.host.listResolvedWorktrees()
    ])
    const folders = this.host.listFolderWorkspaces()
    return installs.flatMap((install): ManagedSkillInstall[] => {
      if (install.scope === 'global') {
        return [
          {
            ...install,
            destination: install.destinationIdentity.startsWith(`global:${runtimeId}:wsl:`)
              ? {
                  scope: 'global' as const,
                  executionTarget: {
                    kind: 'wsl' as const,
                    distro: install.destinationIdentity.slice(`global:${runtimeId}:wsl:`.length)
                  }
                }
              : { scope: 'global' as const }
          }
        ]
      }
      const worktree = worktrees.find(
        (candidate) => install.destinationIdentity === `workspace:${runtimeId}:${candidate.id}`
      )
      const folder = folders.find(
        (candidate) => install.destinationIdentity === `workspace:${runtimeId}:${candidate.id}`
      )
      return worktree
        ? [{ ...install, destination: { scope: 'workspace' as const, worktreeId: worktree.id } }]
        : folder
          ? [
              {
                ...install,
                destination: { scope: 'workspace' as const, folderWorkspaceId: folder.id }
              }
            ]
          : []
    })
  }
  async skillInstallDestinationUsesSsh(destination: SkillInstallRequest['destination']) {
    return isSkillSshDestination(this.host, destination)
  }
  resolveSkillDiscoveryProviderRoots(target: { kind: 'native-host' | 'wsl'; distro?: string }) {
    return resolveSkillDiscoveryProviderRoots(this.host, target)
  }
  beginSkillUpload(request: SkillUploadBeginRequest) {
    return this.requireUploads().begin(request)
  }
  appendSkillUploadChunk(request: SkillUploadChunkRequest) {
    return this.requireUploads().append(request)
  }
  commitSkillUpload(uploadId: string) {
    return this.requireUploads().commit(uploadId)
  }
  cancelSkillUpload(uploadId: string) {
    return this.requireUploads().cancel(uploadId)
  }
}
