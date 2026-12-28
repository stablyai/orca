import type { DirectoryAccountAgentDefinition } from '../../../native-chat/agent-session-wire/providers/structured-agent-definition'
import { CODEX_STRUCTURED_HANDLE_NAMESPACE } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { isCodexTurnOptionKey } from '../turns/codex-turn-option-keys'
import { managedAgentCli } from '../../../managed-agent-cli/managed-agent-cli-registry'

export const CODEX_STRUCTURED_AGENT: DirectoryAccountAgentDefinition = {
  agent: 'codex',
  handleTransport: CODEX_STRUCTURED_HANDLE_NAMESPACE.transport,
  accountHomeVariable: 'CODEX_HOME',
  managedRuntime: () => managedAgentCli('codex').available(),
  // A resumed thread keeps the developer instructions it started with until a compaction.
  instructionsEachStart: false,
  // By default a finished subagent's result waits in the lead's mailbox without starting a turn.
  wakesOnBackgroundExit: 'none',
  capabilities: {
    // A thread with legacy, unpaginated history narrows this to unsupported once it runs.
    rewind: true,
    fork: 'checkpoint',
    compact: true,
    compactBesideBackgroundTasks: true,
    mcpServers: true,
    // A goal change at rest starts the agent first.
    threadGoal: true,
    contextUsage: true,
    imagePrompts: true,
    steering: 'inject',
    // Approval and sandbox policy ride on the thread; the app-server enforces them.
    approvalEnforcement: 'provider'
  },
  restingOptions: {
    acceptsKey: isCodexTurnOptionKey,
    // No built-in list: the client fills the current model from its own unknown-model defaults.
    fallbackModels: () => null,
    // A running child answers only the effort its thread reported, never the model's default.
    effortDefaultsToModel: false
  }
}
