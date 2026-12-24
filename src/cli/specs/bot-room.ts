import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'
import { TEXT_FILE } from './slack'

const MEMBER =
  "Run from the bot's chat in a group room. It reaches that group's rooms only, and this room unless --thread names another (`--thread main` is the original room)."
const WAKES =
  'Each member written as @Name takes a turn there, as when your final message names one. Without an @Name it wakes no one.'

export const BOT_ROOM_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'room', 'read'],
    summary: "Read a group room's posts, with each one's id, link and reactions",
    usage: 'orca bot room read [--thread <id|main>] [--post <id>] [--before <cursor>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'thread', 'post', 'before'],
    notes: [
      MEMBER,
      '--post also takes a post’s orca://bot-group link. Without it, the newest posts print, then the group’s threads and the --before cursor for older posts.'
    ]
  },
  {
    path: ['bot', 'room', 'search'],
    summary: "Find posts by their words in every room of the bot's group",
    usage: 'orca bot room search --query <words> [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'query', 'limit'],
    notes: [
      MEMBER,
      'A post matches when it holds every word. Edited posts match by their new words.'
    ]
  },
  {
    path: ['bot', 'room', 'post'],
    summary: 'Post in a group room or a new thread, now or later',
    usage:
      'orca bot room post (--text <text> | --text-file <path|->) [--thread <id|main> | --new-thread <title> | --under <post>] [--at <when>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'text', 'text-file', 'thread', 'new-thread', 'under', 'at'],
    notes: [
      MEMBER,
      WAKES,
      '--under takes a post in the original room, by id or link, and posts in that post’s own thread, starting it if it has none.',
      'Your final message is already posted in this room, so use this for another thread, a new one, or a later time.',
      '--at takes a while from now (+30m, +2h, +3d) or a time with its zone. Orca posts it once it is running at or after that time.',
      TEXT_FILE
    ]
  },
  {
    path: ['bot', 'room', 'edit'],
    summary: "Replace the text of one of this bot's own posts or replies in a group room",
    usage: 'orca bot room edit --post <id> (--text <text> | --text-file <path|->) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'post', 'text', 'text-file'],
    notes: [MEMBER, 'An edit wakes no one, whoever it names.', TEXT_FILE]
  },
  {
    path: ['bot', 'room', 'react'],
    summary: 'Add an emoji reaction to a post in a group room',
    usage: 'orca bot room react --post <id> --emoji <emoji> [--remove] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'post', 'emoji', 'remove'],
    booleanFlags: ['remove'],
    notes: [MEMBER, 'The emoji is the character itself, such as 👍. A reaction wakes no one.']
  },
  {
    path: ['bot', 'room', 'scheduled'],
    summary: 'List posts waiting to be sent in the group, or cancel one',
    usage: 'orca bot room scheduled [--cancel <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'cancel'],
    notes: [MEMBER, 'A bot cancels only its own.']
  },
  {
    path: ['bot', 'room', 'canvas'],
    summary: "Read or write the room's canvas, one Markdown page its owner and members share",
    usage:
      'orca bot room canvas [--thread <id|main>] [(--text <markdown> | --text-file <path|->) (--revision <r> | --append)] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'thread', 'text', 'text-file', 'revision', 'append'],
    booleanFlags: ['append'],
    notes: [
      MEMBER,
      'Without text it prints the canvas and its revision. Replacing it needs that --revision, so nobody’s words are written over unread; --append adds to its end.',
      TEXT_FILE
    ]
  }
]
