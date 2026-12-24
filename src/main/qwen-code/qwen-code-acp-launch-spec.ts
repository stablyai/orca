import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { QWEN_CODE_ACP_DIALECT } from '../acp/acp-dialects/qwen-code-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { windowsLocalAppDataBinDirectories } from '../acp/launch/acp-windows-install-directories'
import { deliverQwenCodeInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { hasReachedAppVersion } from '../../shared/app-lifecycle/identity/app-version'
import {
  resumeInvocationFromOptions,
  titleSearchResumeAsTargetless,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import {
  parseQwenCodeModelListing,
  QWEN_CODE_MODEL_LISTING_ARGS,
  QWEN_CODE_MODEL_LISTING_MIN_VERSION
} from './qwen-code-model-listing'
import { qwenTrustConfigDir } from './qwen-config-dir'

// Chats and terminals share QWEN_HOME's session store; Session History does not list Qwen rows yet,
// while `resumeAgents` still guards terminal resumes.
const QWEN_CODE_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['qwen-code'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) => {
    // `--fork-session` copies the source into a new session id, so it writes no owned one.
    if (args.includes('--fork-session')) {
      return null
    }
    return titleSearchResumeAsTargetless(
      resumeInvocationFromOptions(args, {
        targetless: ['-c', '--continue'],
        markers: ['-r', '--resume']
      })
    )
  }
}

export const QWEN_CODE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'qwen-code',
  command: 'qwen',
  args: () => ['--acp'],
  env: {},
  dialect: QWEN_CODE_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('qwen-code')?.loginCommand ?? [],
  account: directoryAccountBinding('QWEN_HOME', (homePath) => join(homePath, '.qwen')),
  installDirectories: ({ env, homePath }) =>
    process.platform === 'win32'
      ? windowsLocalAppDataBinDirectories(env, homePath, 'qwen-code')
      : [join(homePath, '.local', 'bin')],
  // 0.16.0 added the auto mode that Approve for me selects.
  minimumVersions: ['0.16.0'],
  // Qwen enforces its own modes, and a new session may start in its auto mode, so each start sets one.
  permissionModeConfig: {
    values: { ask: 'default', 'accept-edits': 'auto-edit', auto: 'auto', 'full-access': 'yolo' }
  },
  // 1.0.0 previews added `--list-models`; from 0.30.8, releases can delete a listing session.
  modelDiscovery: {
    kind: 'command',
    args: QWEN_CODE_MODEL_LISTING_ARGS,
    parse: parseQwenCodeModelListing,
    listingNamesConfiguredModel: false,
    supportsVersion: (version) =>
      hasReachedAppVersion(version, QWEN_CODE_MODEL_LISTING_MIN_VERSION),
    otherReleasesListInSession: {
      inPrivateFolder: true,
      signInMayComeFromProject: true,
      supportsVersion: (version) => hasReachedAppVersion(version, '0.30.8'),
      // Deleting a session leaves its empty project folder, which would pile up in QWEN_HOME.
      envInSessionFolder: (folder) => ({ QWEN_RUNTIME_DIR: folder })
    }
  },
  // Project config is left out: one listing serves every folder, so it must not follow any one.
  modelConfigFiles: ({ env, homePath }) => {
    const dir = qwenTrustConfigDir(env, homePath)
    return [join(dir, 'settings.json'), join(dir, '.env')]
  },
  instructions: deliverQwenCodeInstructions,
  instructionsInWorkspace: true,
  compaction: true,
  compactionInstructions: true,
  transcriptImport: null,
  sessionHistory: QWEN_CODE_SESSION_HISTORY,
  // Before 0.30.8 there is no session/delete: a naming task's session would stay in Qwen's history.
  keepsEverySession: true
}
