import type { AcpDialect } from '../acp/acp-dialects/acp-dialect'

export const GAJAE_CODE_ACP_DIALECT: AcpDialect = {
  // GJC reports thought_level only for the running model; probe the others when picked.
  probesModelEfforts: 'on-demand',
  clientCapabilities: { elicitation: { form: {} } },
  // `/clear` empties the session behind the chat's transcript.
  withheldCommands: ['clear'],
  skillDescription: ({ name, description }) => (name.startsWith('skill:') ? description : null),
  authenticationRequired: (error) => error.code === -32000
}
