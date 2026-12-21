import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { resolveProviderHome } from '../skills/providers/skill-provider-home'
import { expandUnharnessedHome } from './unharnessed-home'
import { loadSkillRootsViaFlag } from '../acp/launch/acp-skill-roots'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import {
  resumeInvocationFromOptions,
  sessionFileResumeTargetMatches
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

const homeVariable = 'UNHARNESSED_CODING_AGENT_DIR'
const defaultHome = (home: string) => join(home, '.unharnessed')

export const UNHARNESSED_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'unharnessed',
  command: 'unharnessed',
  args: () => ['--mode', 'acp'],
  env: {},
  dialect: {},
  skillRoots: loadSkillRootsViaFlag,
  savedSessionId: ({ _meta }) => {
    const saved = z.object({ saved: z.object({ sessionId: z.uuid() }) })
    return saved.parse(_meta?.unharnessed).saved.sessionId
  },
  // session/load replays only the conversation selected at process startup. Never accept a path.
  async prepareSessionStore({ resumeNativeId }) {
    return resumeNativeId ? { args: ['--resume', z.uuid().parse(resumeNativeId)] } : undefined
  },
  loginCommand: ['unharnessed'],
  account: {
    ...directoryAccountBinding(homeVariable, defaultHome),
    async resolve({ launchEnv }) {
      const home = homedir()
      const value = launchEnv[homeVariable]?.trim() || process.env[homeVariable]
      return {
        variable: homeVariable,
        path: resolveProviderHome(expandUnharnessedHome(value, home), home) ?? defaultHome(home)
      }
    }
  },
  installDirectories: () => [],
  minimumVersions: ['0.0.10'],
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: false,
    inPrivateFolder: true,
    argsInSessionFolder: (folder, args) => [...args, '--session-dir', folder]
  },
  // The CLI treats a path as literal instructions.
  instructions: {
    eachStart: true,
    launch: async ({ text }) => ({ args: ['--append-system-prompt', text] })
  },
  transcriptImport: null,
  sessionHistory: {
    rowAgents: [],
    resumeAgents: ['unharnessed'],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: (args) =>
      resumeInvocationFromOptions(args, {
        targetless: ['-c', '--continue'],
        markers: ['-r', '--resume']
      }),
    resumeTargetMatches: sessionFileResumeTargetMatches
  },
  keepsEverySession: true
}
