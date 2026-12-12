import type { CommandSpec } from '../discovery/command-spec'

export const COLAB_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['colab', 'accounts'],
    summary: 'List verified Colab profiles on this host',
    usage: 'orca colab accounts [--json]',
    allowedFlags: ['json'],
    positionalArgs: []
  },
  {
    path: ['colab', 'account-add'],
    summary: 'Verify and save a reference to a Google user ADC file',
    usage: 'orca colab account-add --label <label> --credentials <absolute-file> [--json]',
    allowedFlags: ['label', 'credentials', 'json'],
    positionalArgs: []
  },
  {
    path: ['colab', 'account-forget'],
    summary: 'Forget a saved Colab profile on this host',
    usage: 'orca colab account-forget <id> [--json]',
    allowedFlags: ['id', 'json'],
    positionalArgs: ['id']
  },
  {
    path: ['colab', 'usage'],
    summary: 'Read a saved account’s compute-unit balance and aggregate usage rate',
    usage: 'orca colab usage <id> [--json]',
    allowedFlags: ['id', 'json'],
    positionalArgs: ['id']
  },
  {
    path: ['colab', 'runs'],
    summary: 'List recorded Colab runs for this workspace',
    usage: 'orca colab runs [--json]',
    allowedFlags: ['json'],
    positionalArgs: []
  },
  {
    path: ['colab', 'status'],
    summary: 'Read a run’s stage and recent training output',
    usage: 'orca colab status <id> [--json]',
    allowedFlags: ['id', 'json'],
    positionalArgs: ['id']
  },
  {
    path: ['colab', 'results'],
    summary: 'List run outputs or read a declared JSON metric without releasing the VM',
    usage: 'orca colab results <id> [--file metrics.json] [--json]',
    allowedFlags: ['id', 'file', 'json'],
    positionalArgs: ['id']
  },
  {
    path: ['colab', 'run'],
    summary: 'Run training and evaluation interactively on a Google Colab runtime',
    usage: 'orca colab run [file.py|notebook.ipynb] [--account <id>]',
    positionalArgs: ['file'],
    allowedFlags: ['file', 'selection', 'account'],
    notes: [
      'Run from the workspace terminal on the host with the files, Google user credentials and Colab CLI.'
    ]
  },
  {
    path: ['colab', 'recover'],
    summary: 'Retry the saved output downloads and release the Colab runtime',
    usage: 'orca colab recover <id>',
    positionalArgs: ['id'],
    allowedFlags: ['id']
  },
  {
    path: ['colab', 'stop'],
    summary: 'Release a Colab runtime without downloading its outputs',
    usage: 'orca colab stop <id>',
    positionalArgs: ['id'],
    allowedFlags: ['id'],
    destructive: true
  }
]
