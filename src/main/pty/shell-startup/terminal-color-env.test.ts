import { expect, it } from 'vitest'
import { removeInheritedNoColor } from './terminal-color-env'

it('drops inherited color opt-outs but keeps ones set for the terminal', () => {
  const env = { NO_COLOR: '1', FORCE_COLOR: '0', CLICOLOR: '0', PATH: '/bin' }
  // Why: project env vars such as NO_COLOR=1 were silently removed from every new terminal.
  removeInheritedNoColor(env, { NO_COLOR: '1', CLICOLOR: '0' })
  expect(env).toEqual({ NO_COLOR: '1', CLICOLOR: '0', PATH: '/bin' })
  const inherited = { NO_COLOR: '1', FORCE_COLOR: '0' }
  removeInheritedNoColor(inherited)
  expect(inherited).toEqual({})
})
