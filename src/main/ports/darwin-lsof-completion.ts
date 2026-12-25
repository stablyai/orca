import { LSOF_NONBLOCKING_ARGS } from '../../shared/process-observation/lsof-nonblocking-args'

export function isCompletedCwdLsof(command: string, args: string[], stdout: string): boolean {
  const pidList = args[5]
  if (command !== '/usr/sbin/lsof' || !pidList || !/^[1-9]\d*(?:,[1-9]\d*)*$/.test(pidList)) {
    return false
  }
  const expected = ['-O', ...LSOF_NONBLOCKING_ARGS, '-a', '-p', pidList, '-d', 'cwd', '-Fn']
  if (args.length !== expected.length || !expected.every((arg, index) => arg === args[index])) {
    return false
  }
  if (!/^(?:p[1-9]\d*\nfcwd\nn\/[^\n]*\n)*$/.test(stdout)) {
    return false
  }
  const requested = new Set(pidList.split(','))
  return Array.from(stdout.matchAll(/^p(\d+)$/gm)).every((match) => requested.has(match[1]))
}

export function isCompletedTargetedListenerLsof(
  command: string,
  args: string[],
  stdout: string
): boolean {
  const pidIndex = 1 + LSOF_NONBLOCKING_ARGS.length + 3
  const pidList = args[pidIndex]
  if (command !== '/usr/sbin/lsof' || !pidList || !/^[1-9]\d*(?:,[1-9]\d*)*$/.test(pidList)) {
    return false
  }
  const expected = [
    '-O',
    ...LSOF_NONBLOCKING_ARGS,
    '-nP',
    '-a',
    '-p',
    pidList,
    '-iTCP',
    '-sTCP:LISTEN',
    '-F',
    'pcnd'
  ]
  if (args.length !== expected.length || !expected.every((arg, index) => arg === args[index])) {
    return false
  }
  if (!stdout.endsWith('\n')) {
    return false
  }
  const requested = new Set(pidList.split(','))
  let currentPidValid = false
  for (const line of stdout.slice(0, -1).split('\n')) {
    if (!line) {
      return false
    }
    const tag = line[0]
    const value = line.slice(1)
    if (tag === 'p') {
      if (!requested.has(value)) {
        return false
      }
      currentPidValid = true
    } else if (!currentPidValid || (tag !== 'c' && tag !== 'f' && tag !== 'd' && tag !== 'n')) {
      return false
    }
  }
  return currentPidValid
}
