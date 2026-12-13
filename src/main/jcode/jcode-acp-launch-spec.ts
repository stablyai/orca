import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { GENERIC_ACP_DIALECT } from '../acp/acp-dialects/acp-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverJcodeInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { JCODE_SESSION_HISTORY } from './jcode-session-history'
import { JCODE_TRANSCRIPT_IMPORT } from './jcode-transcript-import'

// jcode keeps every session as <JCODE_HOME>/sessions/<id>.json; its ACP server has no delete, so a
// model listing's session is removed from disk once the listing process exits.
async function discardJcodeListingSession(session: {
  sessionId: string
  accountHomePath: string
}): Promise<void> {
  if (session.sessionId.includes('/') || session.sessionId.includes('\\')) {
    return
  }
  const sessionsDir = join(session.accountHomePath, 'sessions')
  await Promise.all(
    [`${session.sessionId}.json`, `${session.sessionId}.journal.jsonl`].map((name) =>
      rm(join(sessionsDir, name), { force: true })
    )
  )
  // Snapshots in flight leave `.tmp.<pid>.<rand>` siblings beside the session file.
  for (const entry of await readdir(sessionsDir).catch((): string[] => [])) {
    if (entry.startsWith(`${session.sessionId}.tmp.`)) {
      await rm(join(sessionsDir, entry), { force: true })
    }
  }
}

export const JCODE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'jcode',
  command: 'jcode',
  args: () => ['acp'],
  env: {},
  dialect: GENERIC_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('jcode')?.loginCommand ?? [],
  // JCODE_HOME is jcode's whole state dir: config.toml, sessions/ and skills/ sit inside it.
  account: directoryAccountBinding('JCODE_HOME', (homePath) => join(homePath, '.jcode')),
  installDirectories: ({ env, homePath }) =>
    process.platform === 'win32'
      ? [join(env.LOCALAPPDATA ?? join(homePath, 'AppData', 'Local'), 'jcode', 'bin')]
      : [join(homePath, '.local', 'bin')],
  // session/fork (chat/CLI handoff) first shipped in 1.1.8; configOptions came earlier.
  minimumVersions: ['1.1.8'],
  // Its ACP server ignores a session's MCP servers; its own config.toml servers still load.
  botToolsOff: "Jcode doesn't load the tools Orca passes to its chats",
  // Only a session lists models, and jcode cannot delete one over ACP.
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: false,
    discardSession: discardJcodeListingSession
  },
  instructions: deliverJcodeInstructions,
  instructionsInWorkspace: true,
  // Naming sessions have no ACP delete either; without this every chat name would litter
  // ~/.jcode/sessions, so chats keep jcode's own generated session names.
  keepsEverySession: true,
  transcriptImport: JCODE_TRANSCRIPT_IMPORT,
  sessionHistory: JCODE_SESSION_HISTORY
}
