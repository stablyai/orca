import { describe, expect, it } from 'vitest'
import { withClaudeArtifactChoice } from './claude-artifact-env'

const launchEnv = { PATH: '/bin' }

describe('withClaudeArtifactChoice', () => {
  it('sends Artifact tools on when the user did not set the variable', () => {
    expect(withClaudeArtifactChoice(launchEnv, undefined, true, 'linux')).toEqual({
      PATH: '/bin',
      CLAUDE_CODE_ARTIFACT: '1'
    })
  })

  it('sends Artifact tools off when the user did not set the variable', () => {
    expect(withClaudeArtifactChoice(launchEnv, undefined, false, 'linux')).toEqual({
      PATH: '/bin',
      CLAUDE_CODE_ARTIFACT: '0'
    })
  })

  it('overrides an inherited launch value when the user did not set the variable', () => {
    const inherited = { PATH: '/bin', CLAUDE_CODE_ARTIFACT: '1' }
    expect(withClaudeArtifactChoice(inherited, undefined, false, 'linux')).toEqual({
      PATH: '/bin',
      CLAUDE_CODE_ARTIFACT: '0'
    })
  })

  it.each([true, false])(
    'leaves the launch environment unchanged when the user already set the variable (enabled=%s)',
    (enabled) => {
      const configured = { CLAUDE_CODE_ARTIFACT: 'user' }
      const base = { ...launchEnv, ...configured }
      expect(withClaudeArtifactChoice(base, configured, enabled, 'linux')).toEqual({
        PATH: '/bin',
        CLAUDE_CODE_ARTIFACT: 'user'
      })
    }
  )
})
