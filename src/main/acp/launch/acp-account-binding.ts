import type { StructuredAgentCommand } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { chmod, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { resolveStructuredEnvAccountHomePath } from '../../runtime/agent-session/environment/structured-agent-account-home'

import type { AcpPreparedAccount } from './acp-launch-contract'

type AccountPin = { accountHomeVariable: string } | { accountLocatorKind: 'opencode' }

export type AcpAccountBinding = {
  pin: AccountPin
  /** Each launch records the saved profile it ran on, so a usage limit is charged to that profile. */
  recordsLaunchHome?: true
  /** Resolves the current selection without side effects. */
  resolve(input: {
    launchEnv: NodeJS.ProcessEnv
    stateDirectory: string
    /** The agent's configured Arguments, for an agent whose flags select its home. */
    launchArgs?: () => readonly string[]
    hermesProfile?: string
  }): Promise<AgentSessionAccountHome>
  /** Throws if the pinned account belongs to another kind. */
  environment(home: AgentSessionAccountHome, env: Record<string, string>): Record<string, string>
  commandPrefix?(
    home: AgentSessionAccountHome,
    invocation: { command: string; prefixArgs: string[]; explicitCommand: boolean }
  ): string[]
  /** Runs before every spawn, never on reads; `listing` for a model listing, not a chat. */
  prepare?(
    env: Readonly<Record<string, string>>,
    antigravityChatAuth?: AntigravityChatAuthConfig,
    assertCurrent?: () => void,
    purpose?: 'chat' | 'listing',
    envToDelete?: readonly string[],
    invocation?: { command?: string; prefixArgs?: readonly string[]; explicitCommand?: boolean }
  ): Promise<AcpPreparedAccount | void>
}

export function directoryAccountBinding(
  variable: string,
  defaultHome: (homePath: string, env: NodeJS.ProcessEnv) => string
): AcpAccountBinding {
  return {
    pin: { accountHomeVariable: variable },
    resolve: async ({ launchEnv }) => ({
      variable,
      path: resolveStructuredEnvAccountHomePath({
        launchEnv,
        variable,
        defaultPath: defaultHome
      })
    }),
    environment: (home, env) => {
      if (!isLegacyAgentSessionAccountHome(home) || home.variable !== variable) {
        throw new Error(`sessions of this agent pin ${variable}`)
      }
      return { ...env, [variable]: home.path }
    }
  }
}

/** Restricts plaintext sign-in folders to their owner before every spawn. */
export function hostFolderAccountBinding(
  variable: string,
  folderName: string,
  privateSubfolders: readonly string[]
): AcpAccountBinding {
  const { pin, environment } = directoryAccountBinding(variable, () => folderName)
  return {
    pin,
    resolve: async ({ stateDirectory }) => ({ variable, path: join(stateDirectory, folderName) }),
    environment,
    prepare: async (env) => {
      const home = env[variable]
      if (!home) {
        throw new Error(`${variable} is not set`)
      }
      for (const path of [home, ...privateSubfolders.map((name) => join(home, name))]) {
        await mkdir(path, { recursive: true, mode: 0o700 })
        await chmod(path, 0o700)
      }
    }
  }
}

export function accountLaunchCommand(
  binding: AcpAccountBinding,
  home: AgentSessionAccountHome | undefined,
  invocation: StructuredAgentCommand,
  explicitCommand: boolean
): StructuredAgentCommand {
  return home && binding.commandPrefix
    ? { ...invocation, prefixArgs: binding.commandPrefix(home, { ...invocation, explicitCommand }) }
    : invocation
}
