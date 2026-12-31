// Only advertised clients receive finished agents and runs; any other would list them as running work.
export const AGENT_SESSION_BACKGROUND_TASK_FINISHED_RUNS_CAPABILITY =
  'agent-session.background-task-finished-runs.v1' as const
