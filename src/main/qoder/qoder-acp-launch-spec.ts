import { join, posix, win32 } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { QODER_CN_LAUNCH_SPEC } from '../qoder-cn/qoder-cn-acp-launch-spec'

export function qoderInstallDirectories(
  homePath: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  if (platform === 'win32') {
    return [
      win32.join(homePath, '.qoder', 'bin', 'qodercli'),
      win32.join(homePath, '.qoder', 'bin'),
      win32.join(homePath, '.qoder', 'entry')
    ]
  }
  return [
    posix.join(homePath, '.local', 'bin'),
    posix.join(homePath, '.qoder', 'bin'),
    posix.join(homePath, '.qoder', 'entry')
  ]
}

export const QODER_LAUNCH_SPEC: AcpLaunchSpec = {
  ...QODER_CN_LAUNCH_SPEC,
  agent: 'qoder',
  command: 'qodercli',
  loginCommand: agentSessionSetupFor('qoder')?.loginCommand ?? [],
  account: directoryAccountBinding('QODER_CONFIG_DIR', (homePath) => join(homePath, '.qoder')),
  installDirectories: ({ homePath }) => qoderInstallDirectories(homePath),
  modelConfigFiles: ({ env, homePath }) => [
    join(env.QODER_CONFIG_DIR?.trim() || join(homePath, '.qoder'), 'settings.json')
  ],
  sessionHistory: {
    ...QODER_CN_LAUNCH_SPEC.sessionHistory,
    rowAgents: ['qoder'],
    resumeAgents: ['qoder']
  }
}
