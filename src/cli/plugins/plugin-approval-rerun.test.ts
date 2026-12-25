import { expect, it } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { devReloadArgs } from './dev-watch/plugin-dev-watch'
import * as rerun from './plugin-approval-rerun'

it.each([
  ['plugin install a.b --approve --json', 'plugin install a.b --json'],
  ['plugin install a.b --approve --environment prod', 'plugin install a.b --environment prod'],
  ['--approve plugin install a.b', 'plugin install a.b']
])('preserves non-approval arguments in %s', (input, kept) => {
  expect(rerun.approvalRerunCommand(input.split(' '), 'ap1')).toBe(`orca ${kept} --approve ap1`)
})

it('keeps the plugin command when a bare --approve precedes it in dev watch', () => {
  expect(devReloadArgs(['--approve', 'plugin', 'dev', 'watch', 'd'])).toEqual([
    'plugin',
    'dev',
    'reload',
    'd'
  ])
})

it.each([
  ['plugin', 'update', '--approve', '--all', '--json'],
  ['plugin', 'update', '--all', '--approve', 'old1', '--json']
])('retries one plugin from --all with its own approval only: %s', (...rawArgs) => {
  const cwd = process.cwd()
  const client = new RuntimeClient(cwd, undefined, null, null, 'orca')
  const ctx = { client, cwd, flags: new Map(), json: true, rawArgs }
  const plugin = { pluginKey: 'a.b', approvalFingerprint: 'ap1', code: 'failed', message: 'Failed' }
  const [approval] = rerun.perPluginApprovalCommands(ctx, [plugin])
  const [retry] = rerun.perPluginFailureCommands(ctx, [plugin])
  expect(approval).toBe('To approve a.b, run: orca plugin update a.b --json --approve ap1')
  expect(retry).toBe('To retry a.b and see how to fix it, run: orca plugin update a.b --json')
})
