import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { getOrcaUserDataPath } from '../../codex/configuration/homes/codex-home-paths'
import { readLocalAgentHookFootprintOffMain } from '../../codex/trust/project-trust/codex-project-trust-worker-client'
import { readUserClaudeConfigDirAsSet } from '../../claude-accounts/profiles/claude-profile-paths'
import { expandLeadingHomePath } from '../../filesystem/home-path-expansion'
import { captureLoginShellEnvironment } from '../../startup/shell-environment/login-shell-environment'

type AdmissionSettings = Pick<
  GlobalSettings,
  'agentHookAdmission' | 'agentDefaultEnv' | 'codexManagedAccounts'
>

export type LocalAgentHookAdmission = 'legacy' | 'new' | 'unresolved'

export function createLocalAgentHookAdmission(getSettings: () => AdmissionSettings) {
  let inFlight: Promise<LocalAgentHookAdmission> | null = null
  return async (): Promise<LocalAgentHookAdmission> => {
    const marker = getSettings().agentHookAdmission
    if (marker?.version !== 1 || marker.state !== 'candidate') {
      return marker?.version === 1 && marker.state === 'new' ? 'new' : 'legacy'
    }
    inFlight ??= inspect().finally(() => {
      inFlight = null
    })
    return inFlight
  }

  async function inspect(): Promise<LocalAgentHookAdmission> {
    const userHome = homedir()
    const dataRoot = getOrcaUserDataPath()
    const shell = await captureLoginShellEnvironment()
    const settings = getSettings()
    const boundedAccounts = settings.codexManagedAccounts.slice(0, 64)
    const overrides = (values: (string | undefined)[]) =>
      values
        .filter((value): value is string => Boolean(value?.trim()))
        .map((value) => expandLeadingHomePath(value.trim(), userHome))
    const claudeHomes = overrides([
      readUserClaudeConfigDirAsSet(process.env),
      readUserClaudeConfigDirAsSet(shell.env),
      settings.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR
    ])
    const codexHomes = overrides([
      process.env.CODEX_HOME,
      shell.env.CODEX_HOME,
      settings.agentDefaultEnv?.codex?.CODEX_HOME,
      ...boundedAccounts
        .filter((account) => account.managedHomeRuntime !== 'wsl')
        .map((account) => account.managedHomePath)
    ])
    const isHostPath = (home: string) => isAbsolute(home) && !isWslUncPath(home)
    const allKnown =
      boundedAccounts.length === settings.codexManagedAccounts.length &&
      [...claudeHomes, ...codexHomes].every(isHostPath)
    const result = await readLocalAgentHookFootprintOffMain({
      userHome,
      dataRoot,
      claudeHomes: claudeHomes.filter(isHostPath),
      codexHomes: codexHomes.filter(isHostPath),
      observedClaudeConfigDirsPath: join(dataRoot, 'claude-observed-config-dirs.json')
    }).catch(() => 'unknown' as const)
    if (result === 'present') {
      return 'legacy'
    }
    return result === 'absent' &&
      allKnown &&
      (shell.status === 'captured' || process.platform === 'win32')
      ? 'new'
      : 'unresolved'
  }
}
