import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { COPILOT_ACP_DIALECT } from '../acp/acp-dialects/copilot-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverCopilotInstructions } from '../acp/launch/acp-instructions'
import { loadCopilotSkillRoots } from '../acp/launch/acp-skill-roots'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  sessionFileResumeTargetMatches,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { discardCopilotListingSession } from './copilot-listing-session-discard'
import { copilotUserHome, resolveCopilotUserLaunchArgs } from './copilot-acp-user-launch-args'
import { COPILOT_TRANSCRIPT_IMPORT } from './copilot-transcript-import'
import { readCopilotSessionModel } from './copilot-session-model'

// Chats and terminals share Copilot's session store; `--resume` also takes ID prefixes.
const COPILOT_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['copilot'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['--continue'],
      markers: ['-r', '--resume', '--session-id']
    }),
  resumeTargetMatches: sessionFileResumeTargetMatches
}

// Copilot uses its own sign-in (or gh's), so GH_HOST and enterprise policy carry over unchanged.
export const COPILOT_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'copilot',
  command: 'copilot',
  // Permission modes (`off` / `auto` / `on`) are set per session via the ACP `allow_all` config option.
  args: ({ additionalDirs = [] }) => [
    '--acp',
    ...additionalDirs.flatMap((dir) => ['--add-dir', dir])
  ],
  userLaunchArgs: (tokens, env) => resolveCopilotUserLaunchArgs(tokens, copilotUserHome(env)),
  env: {},
  // An inherited allow-all would widen Ask, and COPILOT_ASSISTED_APPROVAL aborts `copilot --acp` on startup.
  scrubEnvironment: (env) => {
    delete env.COPILOT_ALLOW_ALL
    delete env.COPILOT_ASSISTED_APPROVAL
    return ['COPILOT_ALLOW_ALL', 'COPILOT_ASSISTED_APPROVAL']
  },
  dialect: COPILOT_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('copilot')?.loginCommand ?? [],
  account: directoryAccountBinding('COPILOT_HOME', (homePath) => join(homePath, '.copilot')),
  // The install script's default prefix for a non-root user.
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  // Earlier ACP sessions ran without the enterprise's managed settings (policy, MCP, permissions).
  minimumVersions: ['1.0.88'],
  // 1.0.119+ enforces Manual (`off`), Assisted (`auto`), and Allow All (`on`) via its dedicated
  // `allow_all` (`permissions`) selector, orthogonal to `mode` (Agent/Plan/Autopilot).
  // Older supported CLIs (1.0.88–1.0.118) keep Ask/Full access via per-request approvals and ask to update for Assisted.
  permissionModeConfig: {
    minimumVersion: '1.0.119',
    values: { ask: 'off', auto: 'auto', 'full-access': 'on' },
    reopenReportsEnforcedMode: true,
    checkAutoOffered: true
  },
  // Only a session lists the models a plan allows, and Copilot cannot delete sessions over ACP,
  // so it lists in a private temp folder on demand and removes that session's files after exit.
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: false,
    inPrivateFolder: true,
    listsOnDemand: true,
    discardSession: discardCopilotListingSession,
    // Plans whose models are all hidden from the picker (e.g. Copilot Free) list none over ACP,
    // yet `--model auto` still runs; without this row the picker reads as a failed search.
    emptyListingModels: [
      {
        id: 'auto',
        label: 'Auto',
        description: 'Copilot picks a model your plan allows',
        isDefault: true,
        efforts: [],
        effortsKnown: false
      }
    ],
    resumedSessionModel: readCopilotSessionModel
  },
  skillRoots: loadCopilotSkillRoots,
  instructions: deliverCopilotInstructions,
  compaction: true,
  compactionInstructions: true,
  transcriptImport: COPILOT_TRANSCRIPT_IMPORT,
  sessionHistory: COPILOT_SESSION_HISTORY,
  // No session/delete: a naming task's session would land in the user's Copilot history.
  keepsEverySession: true
}
