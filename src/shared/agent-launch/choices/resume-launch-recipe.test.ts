import { describe, expect, it } from 'vitest'
import { resolveResumeLaunchRecipe } from './resume-launch-recipe'

describe('resolveResumeLaunchRecipe', () => {
  const session = { key: 'session_id', id: 's1' } as never

  it('replays the recorded recipe untouched without launch settings', () => {
    expect(
      resolveResumeLaunchRecipe(
        { agentArgs: '--no-daemon', agentEnv: { HTTP_PROXY: 'recorded' } },
        'codex',
        session
      )
    ).toEqual({ agentArgs: '--no-daemon', agentEnv: { HTTP_PROXY: 'recorded' } })
  })

  it('keeps the unrecorded rule of no settings Arguments and empty env (#29898)', () => {
    expect(resolveResumeLaunchRecipe(undefined, 'codex', session)).toEqual({
      agentArgs: '',
      agentEnv: {}
    })
  })

  it('layers current agentDefaultEnv under a recorded recipe, recorded entries winning (#74184)', () => {
    expect(
      resolveResumeLaunchRecipe(
        { agentArgs: '', agentEnv: { HTTP_PROXY: 'recorded' } },
        'codex',
        session,
        {
          settings: {
            agentDefaultEnv: { codex: { HTTP_PROXY: 'current', NO_PROXY: 'localhost' } }
          },
          platform: 'darwin'
        }
      )
    ).toEqual({
      agentArgs: '',
      agentEnv: { HTTP_PROXY: 'recorded', NO_PROXY: 'localhost' }
    })
  })

  it('fills the unrecorded path with current agentDefaultEnv when launch settings are passed (#74184)', () => {
    expect(
      resolveResumeLaunchRecipe(undefined, 'codex', session, {
        settings: {
          agentDefaultEnv: { codex: { HTTP_PROXY: 'current' } }
        },
        platform: 'darwin'
      })
    ).toEqual({ agentArgs: '', agentEnv: { HTTP_PROXY: 'current' } })
  })
})
