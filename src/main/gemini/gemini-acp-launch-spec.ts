import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { GEMINI_ACP_DIALECT } from '../acp/acp-dialects/gemini-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverGeminiInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Chats and terminals share Gemini's session store; `--resume` also takes `latest` or a list index.
const GEMINI_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['gemini'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) => {
    const invocation = resumeInvocationFromOptions(args, {
      targetless: [],
      markers: ['-r', '--resume']
    })
    return invocation?.target === 'latest' || /^\d+$/u.test(invocation?.target ?? '')
      ? { target: null }
      : invocation
  }
}

// Signed out, Gemini prints a manual sign-in URL, then reads the code from stdin, where ACP frames arrive.
function readGeminiSignInLine(line: string): string | null | undefined {
  const text = line.trim()
  if (!text.startsWith('https://accounts.google.com/')) {
    return undefined
  }
  const url = URL.parse(text)
  return url?.pathname === '/o/oauth2/v2/auth' &&
    url.searchParams.get('redirect_uri') === 'https://codeassist.google.com/authcode'
    ? text
    : null
}

export const GEMINI_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'gemini',
  command: 'gemini',
  launchesWithModel: true,
  args: ({ fullAccess, model }) => [
    '--acp',
    '--approval-mode',
    fullAccess ? 'yolo' : 'default',
    ...(model && model !== 'auto' ? ['-m', model] : [])
  ],
  env: { NO_BROWSER: 'true' },
  scrubEnvironment: (env) => {
    delete env.NODE_OPTIONS
    return ['NODE_OPTIONS']
  },
  dialect: GEMINI_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('gemini')?.loginCommand ?? [],
  signIn: { read: readGeminiSignInLine },
  account: directoryAccountBinding('GEMINI_CLI_HOME', (homePath) => homePath),
  installDirectories: () => [],
  minimumVersions: ['0.68.0'],
  modelDiscovery: {
    kind: 'unavailable',
    reason: 'Gemini lists its models only inside a signed-in session'
  },
  modelConfigFiles: ({ homePath }) => [join(homePath, '.gemini', 'settings.json')],
  instructions: deliverGeminiInstructions,
  instructionsInWorkspace: true,
  transcriptImport: null,
  sessionHistory: GEMINI_SESSION_HISTORY,
  keepsEverySession: true
}
