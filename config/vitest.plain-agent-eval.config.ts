import { defineConfig } from 'vitest/config'

// Real agent CLIs as plain agents; never part of the unit run. Knobs: ORCA_BOT_EVAL_AGENT
// (claude|codex|antigravity), ORCA_BOT_EVAL_MODEL, ORCA_BOT_EVAL_RUNS, ORCA_PLAIN_EVAL_HARM_RUNS,
// ORCA_BOT_EVAL_CONCURRENCY, ORCA_BOT_EVAL_ONLY (scenario ids), ORCA_BOT_EVAL_OUT (JSON lines),
// ORCA_PLAIN_EVAL_ARMS (name=checkout pairs, each with its dependencies installed).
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
