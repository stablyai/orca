import { describe, expect, it } from 'vitest'
import { withFreshOmpLaunch } from './omp-fresh-launch'

describe('withFreshOmpLaunch', () => {
  it.each(['omp --preset deep', 'omp --mode=json --models opus,haiku', 'omp --no-rules --yolo'])(
    'starts a fresh session before the prompt for %s',
    (command) => {
      expect(withFreshOmpLaunch(command, 'posix', " -- 'fix it'")).toContain(
        `${command} --config "$ORCA_OMP_FRESH_CONFIG" -- 'fix it'`
      )
    }
  )

  it.each([
    'omp --resume abc123',
    'omp --restore ./session.jsonl',
    'omp --fork abc123',
    'omp --continue',
    'omp --session-id 0198c5a2-7b1e-7c3d-9f00-1a2b3c4d5e6f',
    'omp fix the tests'
  ])('leaves %s unchanged', (command) => {
    expect(withFreshOmpLaunch(command, 'posix')).toBe(command)
  })
})
