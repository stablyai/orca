import { spawn, type ChildProcess } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import { Duplex } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import type { Socket as NetSocket } from 'node:net'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { isOpenSshConfigBackedTarget } from './system-ssh-args'

// Normalize ProxyJump/jumpHost to the ProxyCommand equivalent so ssh2 has one proxy transport path.
type EffectiveProxy =
  | { kind: 'proxy-command'; command: string }
  | { kind: 'jump-host'; jumpHost: string }

export function resolveEffectiveProxy(
  target: SshTarget,
  resolved: SshResolvedConfig | null
): EffectiveProxy | undefined {
  if (isOpenSshConfigBackedTarget(target) && resolved) {
    if (resolved.proxyCommand) {
      return { kind: 'proxy-command', command: resolved.proxyCommand }
    }
    return resolved.proxyJump ? { kind: 'jump-host', jumpHost: resolved.proxyJump } : undefined
  }
  if (target.proxyCommand) {
    return { kind: 'proxy-command', command: target.proxyCommand }
  }
  if (resolved?.proxyCommand) {
    return { kind: 'proxy-command', command: resolved.proxyCommand }
  }
  const jump = target.jumpHost || resolved?.proxyJump
  if (jump) {
    return { kind: 'jump-host', jumpHost: jump }
  }
  return undefined
}

// cmd expands %VAR% inside quotes and can reopen quoting; reject unsafe host/user/port metacharacters rather than fake escaping.
const CMD_UNSAFE_PATTERN = /["%&|<>^\r\n]/

function cmdEscape(s: string): string {
  if (CMD_UNSAFE_PATTERN.test(s)) {
    throw new Error(
      `ProxyCommand value cannot be safely expanded on Windows (unsupported characters): ${s}`
    )
  }
  return `"${s}"`
}

type ShellSpawnConfig = { file: string; args: string[]; windowsVerbatimArguments: boolean }

// ssh2 lacks ProxyCommand; bridge the user snippet's stdin/stdout through config.sock.
function getShellSpawnConfig(command: string): ShellSpawnConfig {
  if (process.platform === 'win32') {
    const comspec = process.env.ComSpec || 'cmd.exe'
    // Match Node shell invocation with /s and verbatim args; cmd does not understand Node's backslash quote escaping.
    return {
      file: comspec,
      args: ['/d', '/s', '/c', `"${command}"`],
      windowsVerbatimArguments: true
    }
  }
  return { file: '/bin/sh', args: ['-c', command], windowsVerbatimArguments: false }
}

// Use the final hop with -W and pass preceding hops as its -J chain, matching OpenSSH.
function jumpHostSpawnArgs(jumpHost: string, host: string, port: number): string[] {
  const hops = jumpHost
    .split(',')
    .map((hop) => hop.trim())
    .filter(Boolean)
  const destination = hops.at(-1) ?? jumpHost
  const chain = hops.slice(0, -1)
  return [
    '-W',
    `${host}:${port}`,
    ...(chain.length > 0 ? ['-J', chain.join(',')] : []),
    '--',
    destination
  ]
}

type ProxyCommandValues = { h: string; n: string; p: string; r: string }

export function expandProxyCommandTokens(
  command: string,
  values: ProxyCommandValues,
  platform: NodeJS.Platform = process.platform
): string {
  const windows = platform === 'win32'
  const escape = windows ? cmdEscape : quotePosixShell
  // cmd reads `%name%` first: a literal `%` needs `^`, which inside quotes is literal, so close the quote around it.
  let inQuotes = false
  // One pass, escaping only tokens present: an unused unsafe user must not refuse the
  // command, a function keeps `$&`/`$'` in values from acting as replacement patterns, and
  // `%%h` stays a literal `%h` because an inserted value is never scanned again.
  return command.replace(
    /"|%([%hnpr])/g,
    (match, key: keyof ProxyCommandValues | '%' | undefined) => {
      if (key === undefined) {
        inQuotes = !inQuotes
        return match
      }
      if (key === '%') {
        return windows ? (inQuotes ? '"^%"' : '^%') : '%'
      }
      return escape(values[key])
    }
  )
}

export function spawnProxyCommand(
  proxy: EffectiveProxy,
  host: string,
  port: number,
  user: string,
  alias: string
): { process: ChildProcess; sock: NetSocket } {
  const proc =
    proxy.kind === 'jump-host'
      ? // Spawn structured ProxyJump argv directly so values cannot escape through a shell.
        spawnProcess({
          program: 'ssh',
          args: jumpHostSpawnArgs(proxy.jumpHost, host, port)
        })
      : (() => {
          const expanded = expandProxyCommandTokens(proxy.command, {
            h: host,
            n: alias,
            p: String(port),
            r: user
          })
          const shell = getShellSpawnConfig(expanded)
          // User-authored ProxyCommand needs verbatim shell semantics; hide its Windows console to avoid focus theft (#10488).
          return spawn(shell.file, shell.args, {
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
            windowsVerbatimArguments: shell.windowsVerbatimArguments
          })
        })()

  // Keep proxy stdout/stdin separate; a bidirectional PassThrough would feed output back as input.
  let cleanedUp = false
  const cleanup = (): void => {
    if (cleanedUp) {
      return
    }
    cleanedUp = true
    proc.stdout!.off('data', onStdoutData)
    proc.stdout!.off('end', onStdoutEnd)
    proc.stderr!.off('data', onStderrData)
    proc.stdin!.off('error', onInputError)
    proc.off('error', onProcessError)
  }
  const onStdoutData = (data: Buffer): void => {
    // Honor Duplex backpressure so slow consumers cannot buffer proxy output unboundedly.
    if (!stream.push(data)) {
      proc.stdout!.pause()
    }
  }
  // Drain stderr or its full pipe blocks the proxy and looks like hung SSH.
  const stderrDecoder = new StringDecoder('utf8')
  const onStderrData = (data: Buffer): void => {
    const text = stderrDecoder.write(data).trimEnd()
    if (text) {
      console.error(`[ssh-proxy-command] ${text}`)
    }
  }
  const onStdoutEnd = (): void => {
    stream.push(null)
  }
  const onInputError = (err: Error): void => {
    stream.destroy(err)
  }
  const onProcessError = (err: Error): void => {
    stream.destroy(err)
  }
  const stream = new Duplex({
    read() {
      proc.stdout!.resume()
    },
    write(chunk, _encoding, cb) {
      proc.stdin!.write(chunk, cb)
    },
    destroy(err, cb) {
      cleanup()
      cb(err)
    }
  })
  proc.stdout!.on('data', onStdoutData)
  proc.stdout!.on('end', onStdoutEnd)
  proc.stderr!.on('data', onStderrData)
  proc.stdin!.on('error', onInputError)
  proc.on('error', onProcessError)

  return { process: proc, sock: stream as unknown as NetSocket }
}
