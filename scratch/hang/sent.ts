// What one desktop sends over SSH, seen from outside the product, and where it stops itself in the middle.
// oxlint-disable-next-line no-restricted-imports -- SAFETY: a lab script, never part of the app's start.
import { Client } from 'ssh2'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { Duplex } from 'node:stream'

const say = (kind: string, more: object = {}): void =>
  void process.stdout.write(`${JSON.stringify({ t: Date.now() / 1000, kind, ...more })}\n`)
const plain = (text: string): string => text.replaceAll(/\/home\/h[a-z0-9]+/gu, '~').slice(0, 400)

// What this desktop sends over SSH, seen from outside the product: every command, and what the hung check answered.
// The product's wrapper, with its last step printing the command instead of running it.
const unwrapped = (sent: string): string => {
  const last = 'exec /bin/sh -c "$decoded"'
  return sent.includes(last)
    ? execFileSync('/bin/sh', ['-c', sent.replace(last, 'printf %s "$decoded"')], {
        encoding: 'utf8',
        maxBuffer: 1 << 24
      })
    : sent
}
type Exec = typeof Client.prototype.exec
const whatOf = (command: string): string =>
  command.includes('HUNG ')
    ? 'check'
    : command.includes('nohup')
      ? 'start'
      : /kill -(TERM|KILL)/u.test(command)
        ? 'kill'
        : command.includes('HOLDER_EXITED_OK')
          ? 'fence-taken-over'
          : command.includes('HOLDER_EXITED ')
            ? 'fence-asked'
            : 'other'
// Where this desktop stops itself, like a laptop that goes to sleep: before the first command under its new lock,
// before the command that starts the server, or right after that command has ended and before it waits for the port.
// `publish`: before an update writes down the server that now runs. `repair`: once the server with damaged files is known
// to be stopped, before the first command of its reinstall and before any timer of that command runs. `promote`: before the command that replaces its files.
const pauseAt = process.env.PROBE_PAUSE
let holderAsked = false
let resumed = false
let firstAfter = false
const pause = (what: string, head: string): void => {
  say('paused-at', { point: pauseAt, what, head })
  process.kill(process.pid, 'SIGSTOP')
  resumed = true
  say('resumed')
}
// Several stops in one desktop, in this order, from the moment the script puts the file there.
// `take`: before it asks for the start lock; `lock`: before its first command under that lock; `moved`: once it has moved
// the host to the Node server and given the lock back, before it asks for the lock again to start that server.
const steps = (process.env.PROBE_STEPS ?? '').split(',').filter(Boolean)
const due = (step: string): boolean =>
  steps[0] === step && existsSync(process.env.PROBE_ARM ?? '/nonexistent')
let stepHolder = false
const stopAt = (head: string): void => {
  say('paused-at', { point: steps.shift(), head })
  stepHolder = false
  process.kill(process.pid, 'SIGSTOP')
  say('went-on')
}
/** Every line the product logs. */
export const logged = (text: string): void => {
  if (due('moved') && text.includes('; running the Node server')) {
    stopAt('')
  }
  if (
    pauseAt === 'repair' &&
    !resumed &&
    text.includes('missing or altered; installing them again')
  ) {
    pause('reinstall', '')
  }
}
type Sent = { what: string; held: boolean; at: number; last?: boolean }
// An update writes down that the new server is ready, asks once more whose lock it is, and then writes the record.
let readyWritten = false
/** Called right before the command's text leaves this desktop. */
const sending = (command: string): Sent => {
  const label = command.replace(/^printf %s __ORCA_SSH_CAPTURE_BEGIN_\S* \S*\n/u, '')
  const what = whatOf(command)
  const isHolder = command.includes('orca-install-lock-holder') && command.includes('HOLDER_READY')
  const fenced = command.includes('.orca-fence-owner')
  const takes = command.includes('lock_made=')
  if ((takes && due('take')) || (stepHolder && fenced && !isHolder && due('lock'))) {
    stopAt(plain(label).slice(0, 110))
  }
  stepHolder ||= isHolder
  const stop =
    !resumed &&
    ((pauseAt === 'lock' && holderAsked && !isHolder && fenced) ||
      (pauseAt === 'launch' && holderAsked && what === 'start') ||
      (pauseAt === 'publish' && holderAsked && /mv -f \S+ \S*orcad-active\.json/u.test(command)) ||
      (pauseAt === 'promote' && command.includes('promote_dir "$payload"')))
  const held = stop || (firstAfter && fenced)
  firstAfter &&= !held
  holderAsked ||= isHolder
  if (stop) {
    pause(what, plain(label).slice(0, 200))
  }
  const last = pauseAt === 'publish' && readyWritten && !resumed
  readyWritten ||= command.includes('candidate-ready')
  const at = Date.now() / 1000
  say('exec', {
    what,
    held,
    ...(takes ? { takes } : {}),
    head: what === 'other' ? plain(label).slice(0, 110) : undefined
  })
  return { what, held, at, last }
}
const exec = Client.prototype.exec as (...args: unknown[]) => Client
Client.prototype.exec = function (this: Client, ...args: unknown[]) {
  const command = unwrapped(String(args[0]))
  // A long command, such as the one that starts the server, goes over stdin once the channel is open.
  const overStdin = command.includes('orca-ssh-stdin-exec')
  let sent = overStdin ? null : sending(command)
  const done = args.at(-1)
  if (
    typeof done === 'function' &&
    (overStdin || resumed || sent?.last || sent?.what !== 'other')
  ) {
    // Only looks on as the bytes arrive: a 'data' listener here would start the stream before the product listens.
    args[args.length - 1] = (error: unknown, channel?: Duplex) => {
      let text = ''
      if (error) {
        say('exec-failed', { what: sent?.what, held: sent?.held, text: plain(String(error)) })
      }
      if (channel) {
        if (overStdin) {
          const end = channel.end as (...args: unknown[]) => Duplex
          channel.end = function (this: Duplex, ...rest: unknown[]) {
            if (!sent && rest[0]) {
              sent = sending(String(rest[0]))
            }
            return end.apply(this, rest)
          } as typeof channel.end
        }
        const push = channel.push
        channel.push = function (this: Duplex, chunk: unknown, ...more: []) {
          text += chunk ? String(chunk) : ''
          return push.call(this, chunk, ...more)
        }
        channel.on('close', () => {
          if (pauseAt === 'wait' && sent?.what === 'start' && !resumed) {
            firstAfter = true
            pause('start ended', '')
          }
          // Before SSH's own timer for the next command starts.
          if (sent?.last && !resumed) {
            pause('only the record is left', '')
          }
          if (sent && (sent.what !== 'other' || resumed)) {
            say('exec-done', {
              what: sent.what,
              held: sent.held,
              lost: text.includes('__ORCAD_FENCE_LOST__'),
              began: sent.at,
              said:
                sent.what === 'check'
                  ? (/HUNG \d+ \d+|OTHER/u.exec(text)?.[0] ?? plain(text))
                  : sent.what === 'start'
                    ? text.length
                    : plain(text)
            })
          }
        })
      }
      done(error, channel)
    }
  }
  return exec.apply(this, args)
} as Exec
const connect = Client.prototype.connect
Client.prototype.connect = function (this: Client, ...args) {
  say('ssh-connect')
  return connect.apply(this, args)
}
