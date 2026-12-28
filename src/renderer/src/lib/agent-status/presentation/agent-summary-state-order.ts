import type { AgentListStatus } from '../../../../../shared/agent-status/presentation/agent-list-status'

/** The states of a workspace's agents, most pressing first. */
export const SUMMARY_STATE_ORDER: readonly AgentListStatus[] = [
  'waiting',
  'blocked',
  'permission',
  // Failures outrank live work, but pending questions come first.
  'failed',
  'working',
  'monitoring',
  'unconfirmed',
  // A user stop is neither new work nor clean completion.
  'interrupted',
  'done',
  // A held but silent pane ranks above idle and below every reporting state.
  'unverifiable',
  'idle'
]
