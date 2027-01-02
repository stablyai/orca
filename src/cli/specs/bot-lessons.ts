import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

const LESSON_NOTES = [
  'Approved lessons live in one canonical host store. Bots read a lesson body only on demand when doing related work.',
  'Nothing proposed by a bot reaches any other bot until the owner explicitly approves it and chooses target bots.'
]

export const BOT_LESSONS_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'lessons', 'propose'],
    summary: 'Propose a generalized reusable lesson for other bots (awaits owner approval)',
    usage:
      'orca bot lessons propose --title <title> --when <whenToUse> (--body <text> | --body-file <path|->) [--for-bot <id-or-name>...] [--task <summary>] [--item <id>] [--source-bot <id-or-name>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'title',
      'when',
      'body',
      'body-file',
      'for-bot',
      'task',
      'item',
      'source-bot'
    ],
    repeatableFlags: ['for-bot'],
    notes: [
      ...LESSON_NOTES,
      'Leave project-specific details out of the lesson body so other bots can apply it safely.',
      'Use --body-file <path> (or - for stdin) for multiline lesson text.',
      'When run from a bot chat, Orca binds provenance to that bot automatically; --source-bot is for owner-authored drafts.'
    ],
    examples: [
      "orca bot lessons propose --title 'Keep portrait hands natural' --when 'Generating portraits with visible hands' --body-file lesson.md --for-bot Illustrator --task 'Campaign banner'"
    ]
  },
  {
    path: ['bot', 'lessons', 'list'],
    summary: 'List shared lessons (bots see only approved lessons assigned to them)',
    usage:
      'orca bot lessons list [--status <pending|approved|declined|withdrawn>] [--bot <id-or-name>] [--source-bot <id-or-name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'status', 'bot', 'source-bot'],
    notes: [
      ...LESSON_NOTES,
      'Prints ids, titles, status, and when-to-use triggers without dumping full bodies. Use `orca bot lessons get <lessonId>` to read one.'
    ]
  },
  {
    path: ['bot', 'lessons', 'get'],
    summary: 'Read a shared lesson including its full body and provenance',
    usage: 'orca bot lessons get <lessonId> [--json]',
    positionalArgs: ['lesson-id'],
    allowedFlags: [...GLOBAL_FLAGS, 'lesson-id'],
    notes: [
      'Bots can read only approved lessons assigned to them; other lessons fail closed as not found.'
    ]
  },
  {
    path: ['bot', 'lessons', 'approve'],
    summary: 'Approve a pending lesson for chosen bots (owner only)',
    usage:
      'orca bot lessons approve <lessonId> --for-bot <id-or-name>... [--title <title>] [--when <whenToUse>] [--body <text> | --body-file <path|->] [--json]',
    positionalArgs: ['lesson-id'],
    allowedFlags: [...GLOBAL_FLAGS, 'lesson-id', 'for-bot', 'title', 'when', 'body', 'body-file'],
    repeatableFlags: ['for-bot'],
    notes: [
      'Owner-only: bots cannot self-approve or alter target bots.',
      'Optional --title, --when, and --body/--body-file edits are saved atomically with approval.'
    ]
  },
  {
    path: ['bot', 'lessons', 'decline'],
    summary: 'Decline a pending lesson proposal (owner only)',
    usage: 'orca bot lessons decline <lessonId> [--json]',
    positionalArgs: ['lesson-id'],
    allowedFlags: [...GLOBAL_FLAGS, 'lesson-id'],
    notes: ['Owner-only: declined proposals never reach any bot.']
  },
  {
    path: ['bot', 'lessons', 'edit'],
    summary: 'Edit a pending or approved shared lesson (owner only; live immediately)',
    usage:
      'orca bot lessons edit <lessonId> [--title <title>] [--when <whenToUse>] [--body <text> | --body-file <path|->] [--for-bot <id-or-name>...] [--json]',
    positionalArgs: ['lesson-id'],
    allowedFlags: [...GLOBAL_FLAGS, 'lesson-id', 'title', 'when', 'body', 'body-file', 'for-bot'],
    repeatableFlags: ['for-bot'],
    notes: [
      'Owner-only: edits to an approved lesson apply immediately to every assigned bot while preserving provenance.'
    ]
  },
  {
    path: ['bot', 'lessons', 'withdraw'],
    summary: 'Withdraw an approved shared lesson from all bots (owner only; live immediately)',
    usage: 'orca bot lessons withdraw <lessonId> [--json]',
    positionalArgs: ['lesson-id'],
    allowedFlags: [...GLOBAL_FLAGS, 'lesson-id'],
    notes: ['Owner-only: immediately hides the lesson from every bot that previously used it.']
  }
]
