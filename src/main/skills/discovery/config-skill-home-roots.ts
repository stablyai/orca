import { join, type posix } from 'node:path'
import { resolveOpenCodeConfigDirectory } from '#shared/agent-launch/plugins/opencode/opencode-config-directory'
import { resolveXdgAppConfigDirectory } from '#shared/agent-launch/environment/xdg-app-config-directory'
import { polytokenHostProfile } from '../../agent-hooks/installation/agent-home-login-shell'
import { polytokenSkillRoot } from '../providers/skill-provider-runtime-roots'
import type { SkillProviderRootOverrides } from '../providers/skill-provider-destinations'

export function configSkillHomeRoots(
  home: string,
  overrides: SkillProviderRootOverrides,
  guest?: Pick<typeof posix, 'join'>
) {
  const env = { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME }
  const guestRoot = (agent: 'muse' | 'opencode' | 'polytoken') =>
    overrides[agent] ?? guest?.join(home, '.config', agent, 'skills')
  const polytoken =
    'polytoken' in overrides
      ? overrides.polytoken
      : guest
        ? guestRoot('polytoken')
        : polytokenSkillRoot(polytokenHostProfile(), undefined, home)
  return [
    ['polytoken', 'Polytoken', polytoken],
    [
      'muse',
      'Muse',
      guest ? guestRoot('muse') : join(resolveXdgAppConfigDirectory(env, home, 'muse'), 'skills')
    ],
    [
      'opencode',
      'OpenCode',
      guest ? guestRoot('opencode') : join(resolveOpenCodeConfigDirectory(env, home), 'skills')
    ]
  ] as const
}
