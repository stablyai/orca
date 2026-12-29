import { join } from 'node:path'
import {
  isSkillInstallProviderId,
  type SkillInstallProviderId
} from '../../../shared/skills/installation/skill-install-providers'
import { detectInstalledAgentsWithShellPathHydration } from '../../preflight/installed-agent-detection'
import {
  readUserClaudeConfigDir,
  resolveClaudeDefaultHome
} from '../../claude-accounts/profiles/claude-profile-paths'
import {
  resolveEnvironmentSkillProviderRoots,
  withClaudeSkillProviderRoot,
  withHermesSkillProviderRoot
} from '../providers/skill-provider-runtime-roots'
import type { BundledSkillServiceInput } from './bundled-skill-installation'
import type { BundledSkillTargetRequest } from './bundled-skill-targets'

export type BundledSkillSelection = {
  names?: readonly string[]
  force?: readonly string[] | 'all'
  installedOnly?: boolean
}

/** App and CLI share host/agent/provider-root resolution so previews cannot disagree. */
export async function localBundledSkillInput(options: {
  userDataPath: string
  destination: BundledSkillTargetRequest['destination']
  /** `--agent`; detected on this host when omitted. */
  agents?: readonly SkillInstallProviderId[]
  /** Added to the detected agents, e.g. a default agent the PATH probe misses. */
  includeAgent?: SkillInstallProviderId
  /** Use the app account router when supplied; otherwise ignore CLAUDE_CONFIG_DIR injected by Orca managed-account terminals. */
  claudeConfigDirectory?: string | null
  selection: BundledSkillSelection
}): Promise<BundledSkillServiceInput> {
  const { destination, selection } = options
  const agents = options.agents ?? [
    ...new Set([
      ...(await detectInstalledAgentsWithShellPathHydration()).filter(isSkillInstallProviderId),
      ...(options.includeAgent ? [options.includeAgent] : [])
    ])
  ]
  return {
    destination,
    agents,
    providerRootOverrides:
      destination.scope === 'global'
        ? await withHermesSkillProviderRoot(
            withClaudeSkillProviderRoot(
              resolveEnvironmentSkillProviderRoots(process.env, destination.homeDirectory),
              options.claudeConfigDirectory ??
                resolveClaudeDefaultHome(
                  destination.homeDirectory,
                  readUserClaudeConfigDir(process.env)
                )
            ),
            destination.homeDirectory
          )
        : {},
    stateDirectory: join(options.userDataPath, 'skill-installs'),
    ...(selection.names ? { names: selection.names } : {}),
    ...(selection.force ? { force: selection.force } : {}),
    ...(selection.installedOnly ? { installedOnly: true } : {})
  }
}
