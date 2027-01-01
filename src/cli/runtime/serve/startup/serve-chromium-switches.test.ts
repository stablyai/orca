import { expect, it } from 'vitest'
import { getDirectServeLaunch } from '../../../../main/startup/cli-launch/cli-launch-redirect'
import { specPaths } from '../../../discovery/command-spec'
import { parseArgs, validateCommandAndFlags } from '../../../arguments/args'
import { COMMAND_SPECS } from '../../../specs'
import { ignoredChromiumSwitchesNote, readServeChromiumSwitches } from './serve-chromium-switches'

function read(line: string): string[] {
  const parsed = parseArgs(line.split(' '), COMMAND_SPECS.flatMap(specPaths), COMMAND_SPECS)
  validateCommandAndFlags(COMMAND_SPECS, parsed)
  expect(parsed.commandPath).toEqual(['serve'])
  expect(parsed.flags.get('port')).toBe('7700')
  return readServeChromiumSwitches(parsed.flags).chromiumSwitches
}

const onLinux = it.runIf(process.platform === 'linux')

onLinux('takes Chromium switches on either side of serve and still refuses a typo', () => {
  const both = ['--no-sandbox', '--proxy-server=http://proxy:1']
  expect(read('--no-sandbox --proxy-server http://proxy:1 serve --port 7700')).toEqual(both)
  expect(read('--proxy-server=http://proxy:1 --no-sandbox serve --port 7700')).toEqual(both)
  expect(read('serve --port 7700 --proxy-server http://proxy:1 --no-sandbox')).toEqual(both)
  expect(() => read('serve --port 7700 --proxy-server')).toThrow('Missing value for --proxy-server')
  expect(read('--disable-features= --user-data-dir= serve --port 7700')).toEqual([])
  for (const typo of ['--proxy-sever=x', '--prot 1', '--no-pairng', '--pairing-adress box']) {
    expect(() => read(`${typo} serve --port 7700`)).toThrow('Unknown flag')
    expect(() => read(`serve --port 7700 ${typo}`)).toThrow('Unknown flag')
  }
})

onLinux('gives switches to plain serve only, not to its subcommands', () => {
  const launch = (line: string) =>
    getDirectServeLaunch(['/x/orca-ide', ...line.split(' ')], {
      platform: 'linux',
      isPackaged: true,
      commandNames: ['serve']
    })
  expect(launch('--no-sandbox serve --port 7700')?.args).toEqual([
    '--no-sandbox',
    'serve',
    '--port',
    '7700'
  ])
  expect(launch('--no-sandbox --user-data-dir=/data serve service status')).toEqual({
    args: ['serve', 'service', 'status'],
    userDataPath: '/data',
    noSandbox: true
  })
})

it('never prints a proxy password', () => {
  expect(ignoredChromiumSwitchesNote(['--proxy-server=http://me:secret@proxy'])).not.toMatch(
    /secret/
  )
})
