import { describe, expect, it } from 'vitest'
import {
  CODEX_READ_ONLY_APP_SERVER_ARGS,
  CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS
} from './codex-read-only-app-server-args'

describe('Codex app-server probe arguments', () => {
  // Managed requirements reject `never` unless danger-full-access is allowed.
  it('overrides legacy approval_policy with on-request', () => {
    expect(CODEX_READ_ONLY_APP_SERVER_ARGS).toEqual([
      '-c',
      'approval_policy=on-request',
      'app-server'
    ])
    expect(CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS).toEqual([
      '-c',
      'approval_policy=on-request',
      '-c',
      'features.plugins=false',
      'app-server'
    ])
  })
})
