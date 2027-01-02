import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'
import { TEXT_FILE } from './slack'

export const BOT_ROOM_POST_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'room-post'],
    summary: 'Post in a group room from a program outside Orca, when its owner allows it',
    usage:
      'orca bot room-post --room <name|id> --as <name> (--text <text> | --text-file <path|->) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'room', 'as', 'text', 'text-file'],
    notes: [
      'The owner allows it per room, in Manage members. The post shows under --as, marked as from outside Orca. It wakes no bot; members read it as quoted history the next time they are asked.',
      TEXT_FILE
    ]
  }
]
