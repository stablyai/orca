import { join } from 'node:path'
import { detectInstalledAgentsWithShellPathHydration } from '../../../preflight/installed-agent-detection'
import { executeSkillInstallRequest } from '../../../skills/install/skill-install-request'
import { executeSkillBundleInstallRequest } from '../../../skills/install/skill-bundle-install-request'
import { skillPackageDownloadOrigins } from '../../../skills/runtime-transfer/skill-package-download-origins'
import { SkillUploadSessionService } from '../../../skills/runtime-upload/skill-upload-session-service'
import { SKILL_UPLOAD_STAGING_ROOT_NAME } from '../../../skills/runtime-upload/skill-upload-staging-ownership'
import type {
  SkillBundleInstallProgress,
  SkillBundleInstallRequest,
  SkillBundleInstallResult
} from '../../../../shared/skills/installation/skill-bundle-install-contract'
import type {
  SkillInstallRequest,
  SkillInstallResult
} from '../../../../shared/skills/installation/skill-install-contract'
import type { RuntimeSkillCommandHost } from './runtime-skill-command-contract'
import type {
  BundledSkillAutoUpdateRequest,
  LocalBundledSkillExecuteRequest,
  BundledSkillInstallResult,
  BundledSkillPlan,
  LocalBundledSkillPlanRequest
} from '../../../../shared/skills/bundled/bundled-skill-plan'
import {
  autoUpdateLocalBundledSkills,
  executeLocalBundledSkills,
  planLocalBundledSkills
} from './runtime-bundled-skill-install'
import {
  createSkillInstallAuthority,
  folderExecutionHostId,
  isSkillSshDestination,
  resolveSkillProviderRoots
} from './runtime-skill-install-authority'

export const SKILL_SSH_UNAVAILABLE = 'skill-install-ssh-relay-unavailable'

export class RuntimeSkillInstallCommands {
  private skillUploadSessions: SkillUploadSessionService | null = null
  private skillUploadSessionsDisposed = false
  protected readonly operations = new Map<string, AbortController>()
  protected readonly progress = new Map<string, SkillBundleInstallProgress>()

  constructor(protected readonly host: RuntimeSkillCommandHost) {}

  protected userDataPath(): string {
    return this.host.getUserDataPath()
  }
  protected requireUploads(): SkillUploadSessionService {
    if (this.skillUploadSessionsDisposed) {
      throw new Error('skill-upload-service-disposed')
    }
    this.skillUploadSessions ??= new SkillUploadSessionService(
      join(this.userDataPath(), 'skill-installs', SKILL_UPLOAD_STAGING_ROOT_NAME)
    )
    return this.skillUploadSessions
  }
  async disposeSkillUploadSessions(): Promise<void> {
    this.skillUploadSessionsDisposed = true
    const sessions = this.skillUploadSessions
    this.skillUploadSessions = null
    await sessions?.dispose()
  }
  // Why: this process serves no SSH target; a managed host installs skills as a paired runtime.
  protected async refuseSshDestination(
    destination: SkillInstallRequest['destination']
  ): Promise<void> {
    if (await isSkillSshDestination(this.host, destination)) {
      throw new Error(SKILL_SSH_UNAVAILABLE)
    }
  }
  protected roots(destination: Parameters<typeof resolveSkillProviderRoots>[1]) {
    return resolveSkillProviderRoots(this.host, destination)
  }
  protected authority() {
    return createSkillInstallAuthority(this.host)
  }
  protected folderExecutionHostId(folder: Parameters<typeof folderExecutionHostId>[0]) {
    return folderExecutionHostId(folder)
  }
  /** Waits until an install to `destination` may start, then gathers what it needs from the host. */
  private async prepareInstall(destination: SkillInstallRequest['destination']) {
    await this.refuseSshDestination(destination)
    await this.host.skillTransactionRecovery
    return {
      allowedDownloadOrigins: skillPackageDownloadOrigins(!this.host.isPackaged()),
      authority: this.authority(),
      stateDirectory: this.userDataPath(),
      requireHttps: this.host.isPackaged(),
      resolveStagedUpload: (...upload: Parameters<SkillUploadSessionService['take']>) =>
        this.requireUploads().take(...upload),
      detectProviders: detectInstalledAgentsWithShellPathHydration,
      resolveProviderRootOverrides: (
        destination: Parameters<typeof resolveSkillProviderRoots>[1]
      ) => this.roots(destination)
    }
  }
  /** Runs one install per operation id; `signal` or `cancelSharedSkillInstall` stops it. */
  private async runCancellableInstall<Result>(
    operationId: string,
    signal: AbortSignal | undefined,
    install: (installSignal: AbortSignal) => Promise<Result>
  ): Promise<Result> {
    if (this.operations.has(operationId)) {
      throw new Error('skill-install-operation-in-progress')
    }
    const controller = new AbortController()
    const abort = () => controller.abort()
    if (signal?.aborted) {
      abort()
    } else {
      signal?.addEventListener('abort', abort, { once: true })
    }
    this.operations.set(operationId, controller)
    try {
      return await install(controller.signal)
    } finally {
      signal?.removeEventListener('abort', abort)
      if (this.operations.get(operationId) === controller) {
        this.operations.delete(operationId)
      }
      this.progress.delete(operationId)
    }
  }
  installSharedSkillRequest(
    request: SkillInstallRequest,
    signal?: AbortSignal
  ): Promise<SkillInstallResult> {
    return this.runCancellableInstall(request.operationId, signal, async (installSignal) =>
      executeSkillInstallRequest(request, {
        ...(await this.prepareInstall(request.destination)),
        signal: installSignal
      })
    )
  }
  installSharedSkillBundleRequest(
    request: SkillBundleInstallRequest,
    signal?: AbortSignal,
    onProgress?: (progress: SkillBundleInstallProgress) => void
  ): Promise<SkillBundleInstallResult> {
    const report = (value: SkillBundleInstallProgress) => {
      this.progress.set(request.operationId, value)
      try {
        onProgress?.(value)
      } catch {}
    }
    return this.runCancellableInstall(request.operationId, signal, async (installSignal) =>
      executeSkillBundleInstallRequest(request, {
        ...(await this.prepareInstall(request.destination)),
        signal: installSignal,
        onProgress: report
      })
    )
  }
  planLocalBundledSkills(request: LocalBundledSkillPlanRequest): Promise<BundledSkillPlan> {
    return planLocalBundledSkills(this.host, request)
  }
  executeLocalBundledSkills(
    request: LocalBundledSkillExecuteRequest
  ): Promise<BundledSkillInstallResult> {
    return executeLocalBundledSkills(this.host, request)
  }
  autoUpdateLocalBundledSkills(
    request: BundledSkillAutoUpdateRequest
  ): Promise<BundledSkillInstallResult> {
    return autoUpdateLocalBundledSkills(this.host, request)
  }
  getSharedSkillInstallProgress(operationId: string) {
    return this.progress.get(operationId) ?? null
  }
  cancelSharedSkillInstall(operationId: string): boolean {
    const operation = this.operations.get(operationId)
    operation?.abort()
    return Boolean(operation)
  }
}
