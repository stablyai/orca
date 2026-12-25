import { describe, expect, it } from 'vitest'
import { ORCA_OMP_FRESH_CONFIG_ENV, withFreshOmpLaunch } from './omp-fresh-launch'

const FRESH_FLAG = `--config "$${ORCA_OMP_FRESH_CONFIG_ENV}"`

describe('withFreshOmpLaunch', () => {
  it('keeps the fresh-session overlay with omp 19.8.14 flags from saved arguments', () => {
    for (const command of [
      'omp --preset deep',
      'omp --smol claude-haiku --slow opus',
      'omp --plan opus',
      'omp --goal ship-it',
      'omp --mode json --add-dir ../lib',
      'omp --cwd /work/repo --session-dir /tmp/sessions',
      'omp --models opus,haiku --service-tier flex',
      'omp --skills git-* --only-mcp github',
      'omp --hook ./hook.ts --plugin-dir ./plugins',
      'omp --approval-mode yolo --warn-cost 1 --max-cost 2',
      'omp --output-schema schema.json --output-schema-mode permissive',
      'omp --mode=json --models opus,haiku',
      'omp --no-rules --no-context-files --no-title',
      'omp --no-tools --offline --hide-thinking',
      'omp --advisor --wait-async --print-thoughts',
      'omp --auto-approve --prewalk'
    ]) {
      expect(withFreshOmpLaunch(command, 'posix')).toContain(FRESH_FLAG)
    }
  })

  it('appends the prompt after the overlay for saved switches and values', () => {
    const command = withFreshOmpLaunch('omp --smol haiku --no-rules', 'posix', " -- 'fix it'")
    expect(command).toContain(`${FRESH_FLAG} -- 'fix it'`)
  })

  it('still leaves resume, picker and positional launches alone', () => {
    for (const command of [
      'omp --resume abc123',
      'omp --restore ./session.jsonl',
      'omp --fork abc123',
      'omp --continue',
      'omp fix the tests'
    ]) {
      expect(withFreshOmpLaunch(command, 'posix')).toBe(command)
    }
  })
})
