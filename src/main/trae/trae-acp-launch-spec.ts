import { join } from 'node:path'
import { z } from 'zod'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'

const traeModelListing = z.lazy(() =>
  z.array(z.object({ name: z.string().trim().min(1), description: z.string().optional() }))
)

export const TRAE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'trae',
  command: 'traecli',
  args: () => ['acp', 'serve'],
  env: {},
  dialect: {},
  loginCommand: agentSessionSetupFor('trae')?.loginCommand ?? [],
  account: directoryAccountBinding('TRAE_HOME', (homePath) => join(homePath, '.trae')),
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin'), join(homePath, '.bin')],
  minimumVersions: ['0.221.0'],
  modelDiscovery: {
    kind: 'command',
    args: ['models', '--json'],
    listingNamesConfiguredModel: false,
    parse: (stdout) =>
      traeModelListing.parse(JSON.parse(stdout)).map(({ name, description }) => ({
        // The ACP model select option uses the display name as its wire value.
        id: name,
        label: name,
        ...(description ? { description } : {}),
        isDefault: false,
        efforts: [],
        effortsKnown: false
      }))
  },
  instructions: {
    // Trae keeps the initial prompt with the session; reopening ignores replacements.
    eachStart: false,
    launch: async ({ text }) => ({
      systemPrompt: { mode: 'append', content: [{ type: 'text', text }] },
      takesSessionInstructions: (initialized) => {
        const capability = initialized.agentCapabilities?.sessionCapabilities?.systemPrompt
        return typeof capability === 'object' && capability !== null && !Array.isArray(capability)
      }
    })
  },
  resumePreference: 'resume',
  transcriptImport: null,
  sessionHistory: {
    rowAgents: [],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: () => null
  },
  keepsEverySession: true
}
