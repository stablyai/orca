import type { CommandSpec } from '../discovery/command-spec'

export const COLAB_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['colab', 'run'],
    summary: 'Run training and evaluation interactively on a Google Colab runtime',
    usage: 'orca colab run [file.py|notebook.ipynb]',
    positionalArgs: ['file'],
    allowedFlags: ['file', 'selection'],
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
