import type { CommandSpec } from '../discovery/command-spec'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'

const ADE_FLAGS = [
  ...LOCAL_COMMAND_FLAGS,
  'root',
  'data-root',
  'runtime-root',
  'provider-home',
  'port',
  'bind',
  'command',
  'unit-dir',
  'dry-run'
]

export const ADE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['ade', 'profile'],
    summary: 'Show the isolated Persistant ADE profile and provider environment',
    usage:
      'orca ade profile [--root <dir>] [--data-root <dir>] [--runtime-root <dir>] [--provider-home <dir>] [--port <port>] [--json]',
    allowedFlags: ADE_FLAGS,
    notes: ['This command only computes paths. It never changes the official Orca profile.']
  },
  {
    path: ['ade', 'doctor'],
    summary: 'Check the isolated Persistant ADE endpoint and profile boundaries',
    usage: 'orca ade doctor [--port <port>] [--bind <ip>] [--json]',
    allowedFlags: ADE_FLAGS,
    notes: [
      'The check opens only the configured ADE port and does not contact the official Orca port 6800.'
    ]
  },
  {
    path: ['ade', 'service', 'render'],
    summary: 'Render the Persistant ADE systemd user service without installing it',
    usage: 'orca ade service render [--command <path>] [--unit-dir <dir>] [--json]',
    allowedFlags: ADE_FLAGS,
    notes: [
      'The generated service has an independent data root, pairing identity, provider home, port and resource limits.'
    ]
  },
  {
    path: ['ade', 'service', 'install'],
    summary: 'Install and start the isolated Persistant ADE systemd user service',
    usage: 'orca ade service install [--command <path>] [--unit-dir <dir>] [--dry-run] [--json]',
    allowedFlags: ADE_FLAGS,
    notes: [
      'Installation is explicit. Until this command is run, no server files or services change.'
    ]
  },
  {
    path: ['ade', 'service', 'status'],
    summary: 'Show Persistant ADE service status',
    usage: 'orca ade service status [--unit-dir <dir>] [--json]',
    allowedFlags: ADE_FLAGS,
    notes: [
      'This reads only persistant-ade.service and never reports the official Orca service as ADE.'
    ]
  },
  {
    path: ['ade', 'service', 'uninstall'],
    summary: 'Stop and remove the Persistant ADE service',
    usage: 'orca ade service uninstall [--unit-dir <dir>] [--json]',
    allowedFlags: ADE_FLAGS,
    notes: ['This removes only persistant-ade.service and its unit file.']
  }
]
