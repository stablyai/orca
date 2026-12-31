// Command-execution preflight helpers, lazy-loaded by `cli-main.ts` after help and argument
// validation so `--help`, group help, and invalid invocations never evaluate runtime caller modules.
export { resolveOrchestrationCliExecutable } from './orchestration/recovery/orchestration-recovery-command'
export { refuseConflictingSessionCallerFlags } from './orchestration/identity/session-caller-flags'
export { dropBorrowedPaneIdentity } from './runtime/claude-background-caller'
export {
  adoptSessionToolCaller,
  isInertAntigravityMcpConnect,
  tradeSessionToolToken
} from './runtime/session-tool-caller'
