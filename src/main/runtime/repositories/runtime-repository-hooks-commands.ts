import {
  getRepoDialableSshTargetId,
  isRepoOnCatalogHost
} from '../../../shared/execution-host/execution-host'
import { scopeHooksToRepoKind } from '../../../shared/folder-workspaces/folder-workspace-hooks'
import { projectGroupIdFromRepoId } from '../../../shared/folder-workspaces/folder-workspace-worktree'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { readFile, stat } from 'node:fs/promises'
import type { WorkspaceHookOwner } from '../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { Repo } from '../../../shared/repository/repo-types'
import type { OrcaHooks } from '../../../shared/workspace-setup/orca-yaml-hook-types'
import type { CreateSourceHooks } from '../../workspace-hooks/create-source-setup-hooks'
import { readHooksFileAsync } from '../../workspace-hooks/hooks'
import { inspectWorkspaceHooks } from '../../workspace-hooks/workspace-hook-inspection'
import {
  getEffectiveHooksFromConfig,
  getEffectiveSetupRunPolicy
} from '../../workspace-hooks/effective-hook-config'
import { resolveHookCommandSourcePolicy } from '../../../shared/workspace-setup/hooks/hook-command-source-policy'
import {
  getSetupConfig,
  getSetupTrustContent
} from '../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { inspectSetupScriptImportCandidates } from '../../../shared/workspace-setup/setup-script-imports'
import { joinWorktreeRelativePath } from '../../filesystem/runtime-relative-paths'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { hashOrcaHookTrustContent } from '../../workspace-hooks/created-worktree-setup-trust'
import type { SetupHooksCreateSource } from '../../../shared/worktree/setup-hooks-create-source'
import type { RuntimeRepoSelector } from '../workspaces/catalog/runtime-repo-selector'

type RuntimeRepositoryHooksCommandsDeps<TRepo extends WorkspaceHookOwner> = {
  resolveRepo: (selector: RuntimeRepoSelector) => Promise<TRepo>
  resolveProjectGroupOwner?: (groupId: string) => WorkspaceHookOwner | null
  readCreateSourceHooks: (
    repo: TRepo,
    source: SetupHooksCreateSource
  ) => Promise<CreateSourceHooks | undefined>
}

export class RuntimeRepositoryHooksCommands<TRepo extends WorkspaceHookOwner = Repo> {
  constructor(private readonly deps: RuntimeRepositoryHooksCommandsDeps<TRepo>) {}

  async getRepoHooks(
    repoSelector: RuntimeRepoSelector,
    options: { createSource?: SetupHooksCreateSource } = {}
  ) {
    const rawSelector = typeof repoSelector === 'string' ? repoSelector : repoSelector.selector
    const groupId = projectGroupIdFromRepoId(
      rawSelector.startsWith('id:') ? rawSelector.slice(3) : rawSelector
    )
    if (groupId && this.deps.resolveProjectGroupOwner) {
      const owner = this.deps.resolveProjectGroupOwner(groupId)
      if (!owner) {
        return {
          hasHooksFile: false,
          hooks: null,
          setupRunPolicy: 'ask' as const,
          source: null,
          archiveTrust: null
        }
      }
      return this.readRepoHooks(owner, options)
    }
    const repo = await this.deps.resolveRepo(repoSelector)
    return this.readRepoHooks(repo, options, (source) =>
      this.deps.readCreateSourceHooks(repo, source)
    )
  }

  private async readRepoHooks(
    repo: WorkspaceHookOwner,
    options: { createSource?: SetupHooksCreateSource },
    readCreateSourceHooks?: (
      source: SetupHooksCreateSource
    ) => Promise<{ hooks: OrcaHooks | null } | undefined>
  ) {
    const connectionId = getRepoDialableSshTargetId(repo)
    // Why: an `ssh:` repo is not served here, nor a folder another host owns; neither reports hooks.
    if (connectionId || (isFolderRepo(repo) && !isRepoOnCatalogHost(repo))) {
      return {
        hasHooksFile: false,
        hooks: null,
        setupRunPolicy: getEffectiveSetupRunPolicy(repo),
        source: null
      }
    }
    const { exists: hasFile, hooks: rawYamlHooks } = await readHooksFileAsync(repo.path)
    const hooks = getEffectiveHooksFromConfig(repo, rawYamlHooks)
    // A create's setup prompt shows the orca.yaml of the ref it checks out; unreadable falls back to the checkout.
    const created =
      readCreateSourceHooks && options.createSource
        ? await readCreateSourceHooks(options.createSource)
        : undefined
    const sharedHooks = created ? created.hooks : scopeHooksToRepoKind(repo, rawYamlHooks)
    const setupConfig = getSetupConfig(repo, sharedHooks)
    return {
      hasHooksFile: hasFile,
      hooks,
      setupRunPolicy: getEffectiveSetupRunPolicy(repo),
      source: hasFile ? ('orca.yaml' as const) : hooks ? ('legacy' as const) : null,
      // Why: `hooks` drops defaultTabs, so clients gate the setup choice on this instead.
      setupConfig,
      // Local-only setup runs the user's own script, which needs no orca.yaml trust.
      setupTrust:
        setupConfig && setupConfig.source !== 'local'
          ? hookTrust(getSetupTrustContent(sharedHooks))
          : undefined,
      // As desktop's archive prompt: only a shared orca.yaml script needs trust. null tells clients none is needed; older hosts omit it.
      archiveTrust: archiveTrust(repo, sharedHooks)
    }
  }

  async checkRepoHooks(
    repoSelector: string,
    options: { background?: boolean; createSource?: SetupHooksCreateSource } = {}
  ) {
    const repo = await this.deps.resolveRepo(repoSelector)
    if (isFolderRepo(repo) && !isRepoOnCatalogHost(repo)) {
      return { status: 'ok' as const, hasHooks: false, hooks: null, mayNeedUpdate: false }
    }
    const connectionId = getRepoDialableSshTargetId(repo)
    if (connectionId) {
      return { status: 'error' as const, hasHooks: false, hooks: null, mayNeedUpdate: false }
    }
    if (options.createSource && !options.background) {
      const created = await this.deps.readCreateSourceHooks(repo, options.createSource)
      if (created) {
        return {
          status: 'ok' as const,
          hasHooks: created.hooks !== null,
          hooks: created.hooks,
          mayNeedUpdate: false,
          ...(created.unreadable ? { unreadable: true as const } : {})
        }
      }
    }
    return inspectWorkspaceHooks(repo, options.background)
  }

  async inspectRepoSetupScriptImports(repoSelector: string) {
    const repo = await this.deps.resolveRepo(repoSelector)
    // A stopped distro's `\\wsl.localhost` paths would boot it for a background inspection.
    if (
      isFolderRepo(repo) ||
      getRepoDialableSshTargetId(repo) ||
      (await blockedWslDistroForPath(repo.path))
    ) {
      return []
    }
    return inspectSetupScriptImportCandidates(
      async (relativePath) => {
        const filePath = windowsFsPath(joinWorktreeRelativePath(repo.path, relativePath))
        try {
          return await readFile(filePath, 'utf-8')
        } catch (error) {
          if (!isENOENT(error)) {
            console.warn('[runtime] Failed to inspect setup script import candidate:', error)
          }
          return null
        }
      },
      {
        fileExists: async (relativePath) => {
          const filePath = windowsFsPath(joinWorktreeRelativePath(repo.path, relativePath))
          try {
            const fileStat = await stat(filePath)
            return !fileStat.isDirectory()
          } catch (error) {
            if (!isENOENT(error)) {
              console.warn('[runtime] Failed to stat setup script import candidate:', error)
            }
            return false
          }
        }
      }
    )
  }
}

function hookTrust(scriptContent: string): { contentHash: string; scriptContent: string } {
  return { contentHash: hashOrcaHookTrustContent(scriptContent), scriptContent }
}

function archiveTrust(
  repo: WorkspaceHookOwner,
  sharedHooks: OrcaHooks | null
): { contentHash: string; scriptContent: string; sharedFolder?: string } | null {
  const localArchive = repo.hookSettings?.scripts.archive?.trim()
  const policy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(localArchive)
  })
  const sharedArchive = sharedHooks?.scripts.archive?.trim()
  if (policy === 'local-only' || !sharedArchive) {
    return null
  }
  // Clients ask for a folder's archive on its own: it runs in the folder every workspace shares.
  return isFolderRepo(repo)
    ? { ...hookTrust(sharedArchive), sharedFolder: repo.path }
    : hookTrust(sharedArchive)
}
