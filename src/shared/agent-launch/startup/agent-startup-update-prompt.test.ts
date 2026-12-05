import { describe, expect, it } from 'vitest'
import { startupUpdatePromptSuppression } from './agent-startup-update-prompt'

describe('startup update prompt suppression', () => {
  it('keeps Claude plugin auto-update on while its own updater stays off', () => {
    for (const agent of ['claude', 'claude-agent-teams'] as const) {
      expect(startupUpdatePromptSuppression(agent).env).toEqual({
        DISABLE_AUTOUPDATER: '1',
        FORCE_AUTOUPDATE_PLUGINS: '1'
      })
    }
  })
})
