import type {
  HookCommandSourcePolicy,
  OrcaHooks,
  RepoHookSettings
} from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { hashOrcaHookContent } from '../../../../../../shared/hashing/orca-hook-content-hash'
import { resolveHookCommandSourcePolicy } from '../../../../../../shared/workspace-setup/hooks/hook-command-source-policy'
import { getSetupTrustContent } from '../../../../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import type { Translate } from '@/i18n/use-translate'
import { getLocalCommandSourcePolicyNotice } from './repository-hook-settings-draft'
import type { YamlHooksState } from './RepositoryHooksYamlStatus'

export function repositoryYamlHooksState({
  yamlHooks,
  hasHooksFile,
  hooksInspectionReady,
  hooksInspectionError,
  mayNeedUpdate
}: {
  yamlHooks: OrcaHooks | null
  hasHooksFile: boolean
  hooksInspectionReady: boolean
  hooksInspectionError: boolean
  mayNeedUpdate: boolean
}): YamlHooksState {
  if (!hooksInspectionReady) {
    return 'checking'
  }
  if (hooksInspectionError) {
    return 'error'
  }
  if (yamlHooks) {
    return 'loaded'
  }
  if (!hasHooksFile) {
    return 'missing'
  }
  return mayNeedUpdate ? 'update-available' : 'invalid'
}

/** Which shared orca.yaml scripts exist, and how they combine with this repo's local scripts. */
export function repositoryHookPolicyView({
  hookSettingsDraft,
  yamlHooks,
  hooksInspectionReady,
  showArchive,
  t
}: {
  hookSettingsDraft: RepoHookSettings
  yamlHooks: OrcaHooks | null
  hooksInspectionReady: boolean
  showArchive: boolean
  t: Translate
}) {
  const { setup, archive } = hookSettingsDraft.scripts
  const sharedSetupTrustContent = getSetupTrustContent(yamlHooks)
  const hasSharedSetupTrust = Boolean(sharedSetupTrustContent)
  const sharedSetupTrustHash = sharedSetupTrustContent
    ? hashOrcaHookContent(sharedSetupTrustContent)
    : null
  const hasSharedArchiveScript = showArchive && Boolean(yamlHooks?.scripts.archive?.trim())
  const hasSharedScript = hasSharedSetupTrust || hasSharedArchiveScript
  const hasLocalScript = Boolean(setup?.trim() || (showArchive && archive?.trim()))
  const commandSourcePolicy: HookCommandSourcePolicy = resolveHookCommandSourcePolicy(
    hookSettingsDraft.commandSourcePolicy,
    { hasLocalScript }
  )
  return {
    hasSharedSetupScript: Boolean(yamlHooks?.scripts.setup?.trim()),
    hasSharedSetupTrust,
    sharedSetupTrustHash,
    hasSharedArchiveScript,
    hasSharedScript,
    commandSourcePolicy,
    localCommandSourceNotice: getLocalCommandSourcePolicyNotice(
      {
        hooksInspectionReady,
        currentPolicy: commandSourcePolicy,
        setupScript: setup,
        archiveScript: showArchive ? archive : undefined,
        hasSharedScript
      },
      t
    )
  }
}
