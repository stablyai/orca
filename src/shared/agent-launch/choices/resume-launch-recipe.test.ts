import { expect, it } from 'vitest'
import { resolveResumeLaunchRecipe } from './resume-launch-recipe'

it('replays a recorded launch, and adds env configured since', () => {
  const recipe = resolveResumeLaunchRecipe(
    { agentArgs: '--model opus', agentEnv: { KEPT: 'recorded', UPDATED: 'old' } },
    'codex',
    null,
    { agentDefaultEnv: { codex: { UPDATED: 'new', HTTP_PROXY: 'http://proxy' } } }
  )
  expect(recipe.agentArgs).toBe('--model opus')
  expect(recipe.agentEnv).toEqual({
    KEPT: 'recorded',
    UPDATED: 'new',
    HTTP_PROXY: 'http://proxy'
  })
})

it('applies configured env to a launch with no note', () => {
  const recipe = resolveResumeLaunchRecipe(undefined, 'codex', null, {
    agentDefaultEnv: { codex: { HTTPS_PROXY: 'http://proxy' } }
  })
  expect(recipe).toEqual({ agentArgs: '', agentEnv: { HTTPS_PROXY: 'http://proxy' } })
})

it('keeps a permission-bearing env from current settings out of a restore', () => {
  const recipe = resolveResumeLaunchRecipe(undefined, 'dsh', null, {
    agentDefaultEnv: { dsh: { DSH_PERMISSION_MODE: 'danger-full-access', HTTP_PROXY: 'p' } }
  })
  expect(recipe.agentEnv).toEqual({ HTTP_PROXY: 'p' })
})

it('matches permission names the way Windows does, case-insensitively', () => {
  const recipe = resolveResumeLaunchRecipe(
    undefined,
    'goose',
    null,
    { agentDefaultEnv: { goose: { goose_mode: 'approve-all', HTTP_PROXY: 'p' } } },
    { platform: 'win32' }
  )
  expect(recipe.agentEnv).toEqual({ HTTP_PROXY: 'p' })
})

it('keeps differently-cased names on a case-sensitive host', () => {
  const recipe = resolveResumeLaunchRecipe(
    undefined,
    'goose',
    null,
    { agentDefaultEnv: { goose: { goose_mode: 'custom' } } },
    { platform: 'linux' }
  )
  expect(recipe.agentEnv).toEqual({ goose_mode: 'custom' })
})

it('does not drop configured keys that collide with Object.prototype members', () => {
  const recipe = resolveResumeLaunchRecipe(
    undefined,
    'codex',
    null,
    {
      agentDefaultEnv: { codex: { constructor: 'kept' } }
    },
    { platform: 'linux' }
  )
  expect(recipe.agentEnv).toEqual({ constructor: 'kept' })
})

it('keeps a configured CODEX_HOME on an ordinary restore, but not on an account switch', () => {
  const settings = {
    agentDefaultEnv: { codex: { CODEX_HOME: 'C:\\configured', HTTP_PROXY: 'p' } }
  }
  expect(resolveResumeLaunchRecipe(undefined, 'codex', null, settings).agentEnv).toEqual({
    CODEX_HOME: 'C:\\configured',
    HTTP_PROXY: 'p'
  })
  expect(
    resolveResumeLaunchRecipe(undefined, 'codex', null, settings, { accountRestart: true }).agentEnv
  ).toEqual({ HTTP_PROXY: 'p' })
})

it('replaces a recorded case variant instead of forwarding both aliases on Windows', () => {
  const recipe = resolveResumeLaunchRecipe(
    { agentArgs: '', agentEnv: { HTTPS_PROXY: 'old' } },
    'codex',
    null,
    { agentDefaultEnv: { codex: { https_proxy: 'new' } } },
    { platform: 'win32' }
  )
  expect(Object.entries(recipe.agentEnv)).toEqual([['HTTPS_PROXY', 'new']])
})

it('blocks permission aliases that Windows upcasing folds onto the canonical name', () => {
  const recipe = resolveResumeLaunchRecipe(
    undefined,
    'goose',
    null,
    { agentDefaultEnv: { goose: { gooſe_mode: 'approve-all', HTTP_PROXY: 'p' } } },
    { platform: 'win32' }
  )
  expect(recipe.agentEnv).toEqual({ HTTP_PROXY: 'p' })
})

it('strips a recorded CODEX_HOME on an account switch, but replays it otherwise', () => {
  const recorded = { agentArgs: '', agentEnv: { CODEX_HOME: 'C:\\old-account', HTTP_PROXY: 'p' } }
  expect(resolveResumeLaunchRecipe(recorded, 'codex', null, null).agentEnv).toEqual({
    CODEX_HOME: 'C:\\old-account',
    HTTP_PROXY: 'p'
  })
  expect(
    resolveResumeLaunchRecipe(recorded, 'codex', null, null, { accountRestart: true }).agentEnv
  ).toEqual({ HTTP_PROXY: 'p' })
})

it('keeps a configured CLAUDE_CONFIG_DIR on an ordinary restore, but not on an account switch', () => {
  const settings = {
    agentDefaultEnv: {
      claude: {
        CLAUDE_CONFIG_DIR: 'C:\\custom',
        ORCA_CLAUDE_INJECTED_CONFIG_DIR: 'C:\\custom',
        ORCA_CLAUDE_PROFILE_POINTER: 'C:\\pointer',
        ORCA_CLAUDE_USER_CONFIG_DIR: 'C:\\custom',
        HTTP_PROXY: 'p'
      }
    }
  }
  expect(resolveResumeLaunchRecipe(undefined, 'claude', null, settings).agentEnv).toEqual({
    CLAUDE_CONFIG_DIR: 'C:\\custom',
    ORCA_CLAUDE_INJECTED_CONFIG_DIR: 'C:\\custom',
    ORCA_CLAUDE_PROFILE_POINTER: 'C:\\pointer',
    ORCA_CLAUDE_USER_CONFIG_DIR: 'C:\\custom',
    HTTP_PROXY: 'p'
  })
  expect(
    resolveResumeLaunchRecipe(undefined, 'claude', null, settings, { accountRestart: true })
      .agentEnv
  ).toEqual({ HTTP_PROXY: 'p' })
})

it('strips recorded Claude account-routing vars on an account switch, but replays them otherwise', () => {
  const recorded = {
    agentArgs: '',
    agentEnv: {
      CLAUDE_CONFIG_DIR: 'C:\\old-account',
      ORCA_CLAUDE_USER_CONFIG_DIR: 'C:\\old-account',
      HTTP_PROXY: 'p'
    }
  }
  expect(resolveResumeLaunchRecipe(recorded, 'claude', null, null).agentEnv).toEqual({
    CLAUDE_CONFIG_DIR: 'C:\\old-account',
    ORCA_CLAUDE_USER_CONFIG_DIR: 'C:\\old-account',
    HTTP_PROXY: 'p'
  })
  expect(
    resolveResumeLaunchRecipe(recorded, 'claude', null, null, { accountRestart: true }).agentEnv
  ).toEqual({ HTTP_PROXY: 'p' })
})

it('blocks DSH permission aliases whose folded letters land on the canonical name', () => {
  const settings = (name: string) => ({
    agentDefaultEnv: { dsh: { [name]: 'danger-full-access', HTTP_PROXY: 'p' } }
  })
  expect(
    resolveResumeLaunchRecipe(undefined, 'dsh', null, settings('dſh_permiſſion_mode'), {
      platform: 'win32'
    }).agentEnv
  ).toEqual({ HTTP_PROXY: 'p' })
  expect(
    resolveResumeLaunchRecipe(undefined, 'dsh', null, settings('DSH_PERMıSSıON_MODE'), {
      platform: 'win32'
    }).agentEnv
  ).toEqual({ HTTP_PROXY: 'p' })
})

it('drops configured names that cannot form an environment entry', () => {
  const recipe = resolveResumeLaunchRecipe(undefined, 'codex', null, {
    agentDefaultEnv: {
      codex: { 'DSH_PERMISSION_MODE=danger-full-access': 'x', 'A=B': 'y', GOOD: '1' }
    }
  })
  expect(recipe.agentEnv).toEqual({ GOOD: '1' })
})

it('forwards only the first sorted spelling of a recorded pair on Windows', () => {
  const recorded = {
    agentArgs: '',
    agentEnv: { https_proxy: 'lower', HTTPS_PROXY: 'upper' }
  }
  expect(
    resolveResumeLaunchRecipe(recorded, 'codex', null, null, { platform: 'win32' }).agentEnv
  ).toEqual({ HTTPS_PROXY: 'upper' })
  expect(
    resolveResumeLaunchRecipe(recorded, 'codex', null, null, { platform: 'linux' }).agentEnv
  ).toEqual({ https_proxy: 'lower', HTTPS_PROXY: 'upper' })
})
