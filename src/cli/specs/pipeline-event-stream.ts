import { LOCAL_COMMAND_FLAGS } from '../arguments/args'
import type { CommandSpec } from '../discovery/command-spec'

const selection = ['api-version', 'id', 'project-id', 'instance-id', 'runtime-id']

export const PIPELINE_EVENT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['pipeline', 'stream', 'describe'],
    summary: 'Discover pipeline event capabilities and JSON schemas',
    usage: 'orca pipeline stream describe --api-version 3',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'api-version']
  },
  {
    path: ['pipeline', 'stream', 'snapshot'],
    summary: 'Read pipeline progress with its durable event watermark',
    usage:
      'orca pipeline stream snapshot --api-version 3 --id <run-id> --project-id <id> --instance-id <id>',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, ...selection]
  },
  {
    path: ['pipeline', 'stream', 'follow'],
    summary: 'Follow committed pipeline events as newline-delimited JSON',
    usage:
      'orca pipeline stream follow --api-version 3 --id <run-id> --project-id <id> --instance-id <id> [--input-file <cursor.json> | --input-json <cursor>] [--until-terminal]',
    allowedFlags: [
      ...LOCAL_COMMAND_FLAGS,
      ...selection,
      'input-file',
      'input-json',
      'until-terminal'
    ],
    booleanFlags: ['until-terminal']
  }
]
