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
  'runtime-entry',
  'unit-dir',
  'dry-run',
  'mobile',
  'address',
  'relay',
  'grant-desktop-control',
  'rotate',
  'device-id',
  'shell',
  'pairing',
  'pairing-address'
]

export const ADE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['ade', 'env'],
    summary: 'Print the isolated Persistant ADE provider environment',
    usage: 'orca ade env [--shell] [--json]',
    allowedFlags: ADE_FLAGS,
    notes: [
      'Use `eval "$(orca ade env --shell)"` on the ADE server before `orca account list` or `orca account add`.',
      'The exported HOME, Codex, Claude and Orca data roots are all under .persistant-ade.'
    ]
  },
  {
    path: ['ade', 'runtime', 'stage'],
    summary: 'Copy an orcad runtime into the isolated Persistant ADE runtime directory',
    usage: 'orca ade runtime stage --source <orcad.js> [--runtime-root <dir>] [--json]',
    allowedFlags: [...ADE_FLAGS, 'source'],
    notes: [
      'The source is copied into ADE storage. Later official Orca updates do not replace the staged package.'
    ]
  },
  {
    path: ['ade', 'pair'],
    summary: 'Create an access link for the isolated Persistant ADE',
    usage:
      'orca ade pair [--mobile] [--address <host>] [--relay] [--grant-desktop-control] [--rotate] [--json]',
    allowedFlags: ADE_FLAGS,
    notes: [
      'This creates a pairing offer from the ADE profile and never uses the official Orca profile.'
    ]
  },
  {
    path: ['ade', 'pair', 'devices'],
    summary: 'List devices paired with Persistant ADE',
    usage: 'orca ade pair devices [--json]',
    allowedFlags: ADE_FLAGS
  },
  {
    path: ['ade', 'pair', 'revoke'],
    summary: 'Revoke a Persistant ADE pairing',
    usage: 'orca ade pair revoke --device-id <id> [--json]',
    allowedFlags: ADE_FLAGS
  },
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
    usage:
      'orca ade service render [--command <path>] [--runtime-entry <orcad.js>] [--pairing] [--pairing-address <host>] [--unit-dir <dir>] [--json]',
    allowedFlags: ADE_FLAGS,
    notes: [
      'The generated service has an independent data root, pairing identity, provider home, port and resource limits.'
    ]
  },
  {
    path: ['ade', 'service', 'install'],
    summary: 'Install and start the isolated Persistant ADE systemd user service',
    usage:
      'orca ade service install [--command <path>] [--runtime-entry <orcad.js>] [--pairing] [--pairing-address <host>] [--unit-dir <dir>] [--dry-run] [--json]',
    allowedFlags: ADE_FLAGS,
    notes: [
      'Installation is explicit. Until this command is run, no server files or services change.',
      'Pairing is disabled by default. Add --pairing only when a client or phone must connect.'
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
