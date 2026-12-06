import type { CommandSpec } from '../discovery/command-spec'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'

const MEM_NOTE =
  'The lease is taken through the reviewed root entry, so the session needs no sudo lines of its own. It writes only inside the worker cgroup and restores the previous limits when it ends.'

export const HOST_MAINTENANCE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['host', 'mem'],
    summary: 'Show the memory lease on this machine and what it allows',
    usage: 'orca host mem [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: [
      'Answers with the phase, the current and baseline limits, the time left, the cooldown and whether the restore timer is armed.',
      'Reads without changing anything: no lease is taken and no limit is raised.',
      'Run this before `orca host mem burst` or `orca host mem hold` to see whether a lease is open, in cooldown, or drifted by an administrator.',
      MEM_NOTE
    ],
    examples: ['orca host mem', 'orca host mem --json']
  },
  {
    path: ['host', 'mem', 'burst'],
    summary: 'Raise the worker memory limits for the default 15 minutes',
    usage: 'orca host mem burst [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: [
      'Raises the worker memory limits by 4 GiB, up to 20 GiB high and 22 GiB max, and arms a timer that puts the previous limits back when the lease ends.',
      'The lease is per cgroup and the host keeps 12 GiB for itself, so a burst on a loaded machine can raise less than asked or wait for a drain.',
      'A burst is refused while another lease is open or while the cooldown after a rollback is still running; `orca host mem hold` is the way to ask for longer.',
      MEM_NOTE
    ],
    examples: ['orca host mem burst', 'orca host mem burst --json']
  },
  {
    path: ['host', 'mem', 'hold'],
    summary: 'Raise the worker memory limits for a chosen duration',
    usage: 'orca host mem hold (--for <30m|2h> | --until <HH:MM>) [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'for', 'until'],
    valueFlags: ['for', 'until'],
    notes: [
      'Same raise as `orca host mem burst`, but the lease lasts as long as asked, from one minute to 24 hours.',
      '--for takes minutes by default and accepts an m or h suffix. --until takes a wall-clock HH:MM; a time already past means tomorrow.',
      'The duration travels to root in a short-lived request file, because the root entry passes no arguments. The file is removed again once the lease is open.',
      'Use --until when the reason has an end, such as a build that must finish before the morning; use --for when only the length is known.',
      MEM_NOTE
    ],
    examples: [
      'orca host mem hold --for 2h',
      'orca host mem hold --until 07:00',
      'orca host mem hold --for 90m --json'
    ]
  },
  {
    path: ['host', 'mem', 'revert'],
    summary: 'End the memory lease now and put the previous limits back',
    usage: 'orca host mem revert [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: [
      'Restores the limits that were in place before the lease and leaves the cooldown running, so another lease cannot start immediately.',
      'Safe to run when no lease is open: it reports the restored phase instead of failing.',
      'Limits an administrator changed by hand during the lease are reported as drift and left alone.',
      MEM_NOTE
    ],
    examples: ['orca host mem revert']
  },
  {
    path: ['host', 'update'],
    summary: 'Refresh package lists and install pending updates on this machine',
    usage: 'orca host update [--check] [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'check'],
    destructive: true,
    notes: [
      'Runs apt-get update, then apt-get upgrade non-interactively with the packaged configuration kept on conflict.',
      'With --check only the package lists are refreshed and the number of upgradable packages is printed; nothing is installed.',
      'Reports whether a reboot is required afterwards and for which packages. A reboot is not performed, because it would end the session.',
      'Runs on the machine the CLI reaches, so a session on a remote host updates that host. Expect this to take minutes on a large update.'
    ],
    examples: ['orca host update --check', 'orca host update', 'orca host update --json']
  },
  {
    path: ['host', 'doctor'],
    summary: 'Report the health of this machine: memory, disk, failed units, restart needs',
    usage: 'orca host doctor [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: [
      'Covers available memory, free space on /, failed systemd units, a pending reboot and the current memory lease.',
      'Prints a verdict of ok, warn or fail and exits 1 on fail, so a script can branch on it.',
      'Read-only apart from the root memory check, which is the same dry run `orca host mem` performs.'
    ],
    examples: ['orca host doctor', 'orca host doctor --json']
  }
]
