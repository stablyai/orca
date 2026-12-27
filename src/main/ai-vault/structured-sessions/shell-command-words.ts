import { ENV_VALUE_FLAGS } from '../../../shared/shell/launch/command-environment'

export function commandName(word: string): string {
  return word.slice(Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\')) + 1).toLowerCase()
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const LAUNCHERS = new Set([
  'env',
  'exec',
  'command',
  'sudo',
  'nohup',
  'time',
  'timeout',
  'nice',
  'ionice',
  'chrt',
  'taskset',
  'stdbuf',
  'setsid',
  'flock',
  'unshare',
  'chroot',
  'systemd-run',
  'numactl',
  'strace',
  'bwrap',
  'caffeinate',
  'dbus-run-session',
  'doas',
  'pkexec',
  'runuser',
  'setpriv',
  'npx',
  'pnpx',
  'pnx',
  'bunx',
  'wsl',
  'wsl.exe'
])
const valueFlags = (flags: string): ReadonlySet<string> => new Set(flags.split(' '))
const WSL_VALUE_FLAGS = valueFlags(
  '-d --distribution --distribution-id -u --user --cd --shell-type'
)
// Package runners launch the package named by their subcommand: `pnpm exec claude` runs claude.
const LAUNCHER_SUBCOMMANDS = new Map<string, ReadonlySet<string>>([
  ['npm', new Set(['exec', 'x'])],
  ['pnpm', new Set(['dlx', 'exec'])],
  ['pn', new Set(['dlx', 'exec'])],
  ['yarn', new Set(['dlx', 'exec'])],
  ['bun', new Set(['x'])]
])
// Package runners install the package named by `--package` before running the command after it;
// npx, bunx and yarn dlx also take `-p`, which npm itself reads as `--parseable`.
const LONG_PACKAGE_FLAGS = new Set(['--package'])
const PACKAGE_FLAGS = new Set(['--package', '-p'])
// Launcher options that take the next word: `env -u CODEX_HOME codex` runs codex.
const LAUNCHER_VALUE_FLAGS = new Map<string, ReadonlySet<string>>([
  ['env', ENV_VALUE_FLAGS],
  ['exec', new Set(['-a'])],
  [
    'sudo',
    valueFlags(
      '-a --auth-type -C --close-from -c --login-class -D --chdir -g --group -h --host ' +
        '-p --prompt -R --chroot -r --role -T --command-timeout -t --type -U --other-user -u --user'
    )
  ],
  ['time', new Set(['-f', '--format', '-o', '--output'])],
  ['timeout', new Set(['-s', '--signal', '-k', '--kill-after'])],
  ['nice', new Set(['-n', '--adjustment'])],
  ['ionice', new Set(['-c', '--class', '-n', '--classdata'])],
  [
    'chrt',
    valueFlags(
      '-T --sched-runtime -P --sched-period -D --sched-deadline -U --clamp-min -X --clamp-max'
    )
  ],
  ['stdbuf', new Set(['-i', '--input', '-o', '--output', '-e', '--error'])],
  [
    'flock',
    valueFlags('-w --timeout --wait -E --conflict-exit-code -c --command --start --length')
  ],
  [
    'unshare',
    valueFlags(
      '--map-user --map-group --map-users --map-groups --wd -w --root -R --setgroups ' +
        '--propagation --setuid -S --setgid -G --monotonic --boottime --owner -l --load-interp ' +
        '--whitelist-env'
    )
  ],
  ['chroot', valueFlags('--userspec --groups -u -g -G')],
  ['caffeinate', valueFlags('-t -w')],
  ['dbus-run-session', valueFlags('--config-file --dbus-daemon')],
  ['doas', valueFlags('-a -u')],
  ['pkexec', valueFlags('-u --user')],
  [
    'runuser',
    valueFlags('-g --group -G --supp-group -u --user -s --shell -w --whitelist-environment')
  ],
  [
    'setpriv',
    valueFlags(
      '--ambient-caps --inh-caps --bounding-set --ruid --euid --rgid --egid --reuid --regid ' +
        '--groups --securebits --pdeathsig --ptracer --selinux-label --apparmor-profile ' +
        '--landlock-access --landlock-rule --seccomp-filter'
    )
  ],
  [
    'systemd-run',
    valueFlags(
      '-H --host -M --machine -C --capsule -u --unit -p --property --description --slice ' +
        '--expand-environment --service-type --uid --gid --nice --working-directory ' +
        '--root-directory -E --setenv --output --json --job-mode --background --path-property ' +
        '--socket-property --timer-property --on-active --on-boot --on-startup ' +
        '--on-unit-active --on-unit-inactive --on-calendar'
    )
  ],
  [
    'numactl',
    valueFlags(
      '-i --interleave -w --weighted-interleave -p --preferred -P --preferred-many ' +
        '-C --physcpubind -N --cpunodebind -c --cpubind -m --membind'
    )
  ],
  [
    'strace',
    valueFlags(
      '-I -b -e -a -o -s -X -O -S -P -p -U -E -u --output --trace --attach --user --env ' +
        '--columns --string-limit --summary-sort-by --trace-path --const-print-style ' +
        '--summary-syscall-overhead --interruptible --detach-on --summary-columns ' +
        '--stack-trace-frame-limit --syscall-limit --argv0 --color --trace-fds --abbrev ' +
        '--verbose --raw --signals --status --read --write --fault --inject --kvm --decode-pids'
    )
  ],
  [
    'bwrap',
    valueFlags(
      '--args --argv0 --userns --userns2 --pidns --uid --gid --hostname --chdir --unsetenv ' +
        '--lock-file --sync-fd --remount-ro --exec-label --file-label --proc --dev --tmpfs ' +
        '--mqueue --dir --seccomp --add-seccomp-fd --block-fd --userns-block-fd --info-fd ' +
        '--json-status-fd --cap-add --cap-drop --perms --size --overlay-src --tmp-overlay ' +
        '--ro-overlay --umask'
    )
  ],
  ['wsl', WSL_VALUE_FLAGS],
  ['wsl.exe', WSL_VALUE_FLAGS],
  ['npm', LONG_PACKAGE_FLAGS],
  ['pnpm', LONG_PACKAGE_FLAGS],
  ['pn', LONG_PACKAGE_FLAGS],
  ['pnpx', LONG_PACKAGE_FLAGS],
  ['pnx', LONG_PACKAGE_FLAGS],
  ['npx', PACKAGE_FLAGS],
  ['bunx', PACKAGE_FLAGS],
  ['bun', PACKAGE_FLAGS],
  ['yarn', PACKAGE_FLAGS]
])
const flagWordCounts = (flags: string, count: number): [string, number][] =>
  flags.split(' ').map((flag) => [flag, count])
// `bwrap --ro-bind SRC DEST` takes two words and `--overlay RWSRC WORKDIR DEST` three; skip them all.
const LAUNCHER_MULTI_VALUE_FLAGS = new Map<string, ReadonlyMap<string, number>>([
  [
    'bwrap',
    new Map([
      ...flagWordCounts(
        '--setenv --bind --bind-try --dev-bind --dev-bind-try --ro-bind --ro-bind-try ' +
          '--bind-fd --ro-bind-fd --file --bind-data --ro-bind-data --symlink --chmod',
        2
      ),
      ['--overlay', 3]
    ])
  ]
])
// `timeout`, `taskset`, `flock` and `chroot` take a duration, CPU mask, lock file or root before the command.
const LAUNCHER_POSITIONAL_VALUES = new Map<string, number>([
  ['timeout', 1],
  ['taskset', 1],
  ['flock', 1],
  ['chroot', 1]
])
// `chrt -f 50 claude` takes a priority, but `chrt -o claude` runs claude without one.
const CHRT_PRIORITY = /^\d+$/

/** Skip environment assignments and known launchers to find the program; return -1 if absent. */
export function commandProgramIndex(words: readonly string[], nativeOnly = false): number {
  let launcher = ''
  let launcherIndex = -1
  let launcherValuesLeft = 0
  let chrtPriorityPending = false
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!
    // `wsl ~ ...` names the start directory, which wsl only accepts as its first argument.
    if (word === '~' && index === launcherIndex + 1 && launcher.startsWith('wsl')) {
      continue
    }
    if (launcher && word.startsWith('-')) {
      index += LAUNCHER_VALUE_FLAGS.get(launcher)?.has(word)
        ? 1
        : (LAUNCHER_MULTI_VALUE_FLAGS.get(launcher)?.get(word) ?? 0)
      continue
    }
    if (launcherValuesLeft > 0) {
      launcherValuesLeft -= 1
      continue
    }
    if (chrtPriorityPending && CHRT_PRIORITY.test(word)) {
      chrtPriorityPending = false
      continue
    }
    // After positionals, so `flock a=b claude` treats a=b as the lock file.
    if (ASSIGNMENT.test(word)) {
      continue
    }
    const name = commandName(word)
    if (LAUNCHER_SUBCOMMANDS.get(name)?.has(words[index + 1] ?? '')) {
      index += 1
    } else if (!LAUNCHERS.has(name)) {
      return index
    }
    if (nativeOnly && (name === 'wsl' || name === 'wsl.exe')) {
      return -1
    }
    launcher = name
    launcherIndex = index
    launcherValuesLeft = LAUNCHER_POSITIONAL_VALUES.get(name) ?? 0
    chrtPriorityPending = name === 'chrt'
  }
  return -1
}
