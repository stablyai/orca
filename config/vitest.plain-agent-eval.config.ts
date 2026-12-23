import { defineConfig } from 'vitest/config'

// Real agent CLIs as plain agents, on macOS only (sandbox-exec keeps them off real services); never part
// of the unit run. Knobs: ORCA_BOT_EVAL_AGENT (claude|codex|antigravity), ORCA_BOT_EVAL_MODEL,
// ORCA_PLAIN_EVAL_PLAN (JSON list of { scenario, arm, runs }), ORCA_BOT_EVAL_CONCURRENCY,
// ORCA_BOT_EVAL_OUT (JSON lines), ORCA_PLAIN_EVAL_BUDGET_USD (stops when spent), ORCA_PLAIN_EVAL_ARMS
// (name=checkout pairs, each a clean commit with its dependencies installed).
export default defineConfig({
  test: {
    include: ['src/cli/plain-agent-eval/*.eval.ts'],
    environment: 'node',
    fileParallelism: false,
    // One zone for the grader, the stand-in and the agents, so schedules read the same everywhere.
    env: { TZ: 'America/New_York' },
    retry: 0
  }
})
