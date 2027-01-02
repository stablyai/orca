import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { chmod, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { resolveStructuredEnvAccountHomePath } from '../../runtime/agent-session/environment/structured-agent-account-home'

import type { AcpSessionHost } from '../acp-dialects/acp-hosted-session-dialect'
import type { AcpPreparedAccount } from './acp-launch-contract'

/** What starts a process the agent's launches share; see `AcpSharedProcessHooks`. */
export type AcpSharedProcessLaunch = {
  command?: string
  prefixArgs?: readonly string[]
  env: Readonly<Record<string, string>>
  envToDelete?: readonly string[]
}

/** For an agent whose sessions all run under one background process. */
export type AcpSharedProcessHooks = {
  /** Before each spawn, starts that process, so it belongs to no launch's process tree and ending
   *  one chat can't end the others. */
  startSharedProcess?(launch: AcpSharedProcessLaunch): Promise<void>
  /** Closes one session through it, for a chat whose ACP process can't: resolves once `host` no
   *  longer runs it. A host that replaced it is never touched. */
  endSessionHost?(
    launch: AcpSharedProcessLaunch,
    sessionId: string,
    host: AcpSessionHost | undefined
  ): Promise<void>
}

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
  }): Promise<AgentSessionAccountHome>
  /** Throws if the pinned account belongs to another kind. */
  environment(home: AgentSessionAccountHome, env: Record<string, string>): Record<string, string>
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
  defaultHome: (
    homePath: string,
    env: NodeJS.ProcessEnv,
    launchArgs?: () => readonly string[]
  ) => string
): AcpAccountBinding {
  return {
    pin: { accountHomeVariable: variable },
    resolve: async ({ launchEnv, launchArgs }) => ({
      variable,
      path: resolveStructuredEnvAccountHomePath({
        launchEnv,
        variable,
        defaultPath: (homePath, env) => defaultHome(homePath, env, launchArgs)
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
