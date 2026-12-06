import { expect, it } from 'vitest'
import { daemonLaunchArguments } from './provider-relay-daemon-launch-arguments'

const DIR = '/Users/someone/Library/Application Support/orca'
const NONCE = '4c219bf7-737b-4f54-8dfb-25b7b69634e1'
const launch = {
  socketPath: `${DIR}/daemon/daemon-v68.sock`,
  tokenPath: `${DIR}/daemon/daemon-v68.token`,
  launchNonce: NONCE
}

/** The launcher's arguments, as it writes them after the entry script. */
function argv(change: (args: string[]) => string[] = (args) => args): string[] {
  return change([
    `${DIR}/host/Orca Agents`,
    '--max-semi-space-size=4',
    `${DIR}/host/out/main/daemon-entry.js`,
    '--socket',
    launch.socketPath,
    '--token',
    launch.tokenPath,
    '--pid-record',
    `${DIR}/daemon/daemon-v68.pid`,
    '--launch-nonce',
    NONCE,
    '--entry-path',
    '/Applications/Orca.app/out/main/daemon-entry.js',
    '--app-version',
    '1.4.289'
  ])
}
/** As macOS `ps` prints them, and as procfs holds them. */
const forms = [
  ['flattened', (args: string[]) => args.join(' ')],
  ['separate', (args: string[]) => `${args.join('\0')}\0`]
] as const

it.each(forms)('reads the socket, token and nonce exactly from a %s command line', (_, line) => {
  expect(daemonLaunchArguments(line(argv()))).toEqual(launch)
  // A longer nonce is another nonce, never a match for the one it starts with.
  const longer = argv((args) => args.map((arg) => (arg === NONCE ? `${NONCE}0` : arg)))
  expect(daemonLaunchArguments(line(longer))?.launchNonce).toBe(`${NONCE}0`)
})

it.each(forms)('reads nothing from an ambiguous or unsupported %s command line', (_, line) => {
  const without = (flag: string) => argv((args) => args.filter((_arg, i) => args[i] !== flag))
  for (const args of [
    // A flag given twice: which value the daemon acts on can't be read off the line.
    argv((all) => [...all, '--launch-nonce', 'another']),
    argv((all) => [...all, '--socket', '/another.sock']),
    without('--launch-nonce'),
    without('--pid-record'),
    // Not the launcher's order.
    argv((all) => [...all.slice(0, 3), ...all.slice(9, 11), ...all.slice(3, 9), ...all.slice(11)]),
    // Not the daemon entry.
    argv((all) => all.map((arg) => arg.replace('daemon-entry.js', 'other-entry.js'))),
    ['sh', '-c', `echo --socket ${launch.socketPath} --launch-nonce ${NONCE}`]
  ]) {
    expect(daemonLaunchArguments(line(args))).toBeNull()
  }
  expect(daemonLaunchArguments('')).toBeNull()
})

it('reads nothing from a flattened line whose path holds a flag of its own', () => {
  const line = argv((args) =>
    args.map((arg) => (arg === launch.socketPath ? '/tmp/a --token /tmp/b' : arg))
  ).join(' ')
  expect(daemonLaunchArguments(line)).toBeNull()
})
