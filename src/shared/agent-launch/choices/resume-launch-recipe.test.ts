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

  it('excludes permission-derived env from a recorded resume replay', () => {
    const result = resolveResumeLaunchRecipe(
      { agentArgs: '', agentEnv: { HTTP_PROXY: 'recorded' } },
      'goose',
      session,
      {
        settings: {
          agentPermissionDefault: 'full-access',
          agentDefaultEnv: { goose: { HTTP_PROXY: 'current' } }
        },
        platform: 'darwin'
      }
    )

    expect(result.agentEnv).toEqual({ HTTP_PROXY: 'recorded' })
    expect(Object.values(result.agentEnv)).not.toContain('auto')
  })

  it('keeps configured env on an unrecorded resume with typed permissions', () => {
    expect(
      resolveResumeLaunchRecipe(undefined, 'codex', session, {
        settings: {
          agentPermissionDefault: 'full-access',
          agentDefaultEnv: { codex: { HTTP_PROXY: 'proxy-config' } }
        },
        platform: 'darwin'
      })
    ).toEqual({ agentArgs: '', agentEnv: { HTTP_PROXY: 'proxy-config' } })
  })

  it('fills recorded gaps with configured env when permissions are typed', () => {
    expect(
      resolveResumeLaunchRecipe(
        { agentArgs: '', agentEnv: { OTHER: 'recorded' } },
        'codex',
        session,
        {
          settings: {
            agentPermissionDefault: 'full-access',
            agentDefaultEnv: { codex: { HTTP_PROXY: 'proxy-config' } }
          },
          platform: 'darwin'
        }
      )
    ).toEqual({ agentArgs: '', agentEnv: { OTHER: 'recorded', HTTP_PROXY: 'proxy-config' } })
  })

  it('keeps the empty env for an unrecorded resume with typed permissions and nothing configured', () => {
    expect(
      resolveResumeLaunchRecipe(undefined, 'goose', session, {
        settings: { agentPermissionDefault: 'full-access' },
        platform: 'darwin'
      })
    ).toEqual({ agentArgs: '', agentEnv: {} })
  })

  it('drops configured case variants of recorded keys so the recording wins on Windows', () => {
    expect(
      resolveResumeLaunchRecipe(
        { agentArgs: '', agentEnv: { HTTP_PROXY: 'recorded' } },
        'codex',
        session,
        {
          settings: {
            agentDefaultEnv: { codex: { http_proxy: 'configured' } }
          },
          platform: 'win32'
        }
      )
    ).toEqual({ agentArgs: '', agentEnv: { HTTP_PROXY: 'recorded' } })
  })

  it('keeps case-variant configured keys on case-sensitive platforms', () => {
    expect(
      resolveResumeLaunchRecipe(
        { agentArgs: '', agentEnv: { HTTP_PROXY: 'recorded' } },
        'codex',
        session,
        {
          settings: {
            agentDefaultEnv: { codex: { http_proxy: 'configured' } }
          },
          platform: 'darwin'
        }
      )
    ).toEqual({ agentArgs: '', agentEnv: { HTTP_PROXY: 'recorded', http_proxy: 'configured' } })
  })
})
