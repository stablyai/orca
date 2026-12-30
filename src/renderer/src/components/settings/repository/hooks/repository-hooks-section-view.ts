import type {
  HookCommandSourcePolicy,
  OrcaHooks,
  RepoHookSettings
} from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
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
  storedScripts,
  yamlHooks,
  hooksInspectionReady,
  showArchive,
  t
}: {
  hookSettingsDraft: RepoHookSettings
  /** The notice says that local scripts are saved, so typed ones don't count. */
  storedScripts: RepoHookSettings['scripts'] | undefined
  yamlHooks: OrcaHooks | null
  hooksInspectionReady: boolean
  showArchive: boolean
  t: Translate
}) {
  const { setup, archive } = hookSettingsDraft.scripts
  const hasSharedSetupTrust = Boolean(getSetupTrustContent(yamlHooks))
  const hasSharedArchiveScript = showArchive && Boolean(yamlHooks?.scripts.archive?.trim())
  const hasSharedScript = hasSharedSetupTrust || hasSharedArchiveScript
  const hasLocalScript = Boolean(setup?.trim() || (showArchive && archive?.trim()))
  const commandSourcePolicy: HookCommandSourcePolicy = resolveHookCommandSourcePolicy(
    hookSettingsDraft.commandSourcePolicy,
    { hasLocalScript }
  )
  const storedSetup = storedScripts?.setup
  const storedArchive = showArchive ? storedScripts?.archive : undefined
  return {
    hasSharedSetupScript: Boolean(yamlHooks?.scripts.setup?.trim()),
    hasSharedSetupTrust,
    hasSharedArchiveScript,
    hasSharedScript,
    commandSourcePolicy,
    localCommandSourceNotice: getLocalCommandSourcePolicyNotice(
      {
        hooksInspectionReady,
        currentPolicy: resolveHookCommandSourcePolicy(hookSettingsDraft.commandSourcePolicy, {
          hasLocalScript: Boolean(storedSetup?.trim() || storedArchive?.trim())
        }),
        setupScript: storedSetup,
        archiveScript: storedArchive,
        hasSharedScript
      },
      t
    )
  }
}
