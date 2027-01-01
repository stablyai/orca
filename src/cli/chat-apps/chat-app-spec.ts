// Composes static CLI CommandSpec entries for a chat app from its typed verb opt-ins.
import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'
import type { ChatAppSource } from '#shared/connectors/chat-app-registry'
import { CORE_CHAT_VERBS, type CoreChatVerb } from '#shared/connectors/connector-action-metadata'

export const CHAT_TEXT_FILE_NOTE =
  'Pass multiline text as a file with --text-file <path> (- reads stdin), not a heredoc: heredocs can hang the shell when macOS pipe memory is low.'

export const CHAT_ONE_FILE_NOTE = 'Takes one --file; to attach several files, run it once for each.'

export const CHAT_WOKEN_NOTE =
  'To answer the thread that woke you, use `orca bot reply`; a post there is refused.'

type ChatAppVerbSpec = {
  readonly summary: string
  readonly usage: string
  readonly extraFlags?: readonly string[]
  readonly notes: readonly string[]
}

type ChatAppSpecRegistration = {
  readonly source: ChatAppSource
  readonly command: string
  readonly verbs: Partial<Record<CoreChatVerb, ChatAppVerbSpec>>
  /** App-specific surfaces (e.g. Slack pin, canvas, list, scheduled) kept local to that app. */
  readonly extraSpecs?: readonly CommandSpec[]
  /** Optional core verb before which native extraSpecs are placed (preserves legacy Slack help order). */
  readonly extraSpecsBefore?: CoreChatVerb
}

type CoreVerbShape = {
  readonly flags: readonly string[]
  readonly positional: readonly string[]
  readonly singleUse?: readonly string[]
  readonly destructive?: true
  readonly aliasVerb?: string
}

const CORE_VERB_SHAPES: Readonly<Record<CoreChatVerb, CoreVerbShape>> = {
  find: { flags: ['query', 'workspace'], positional: ['query'] },
  check: { flags: ['ref'], positional: ['ref'] },
  read: { flags: ['ref', 'limit', 'before'], positional: ['ref'] },
  post: { flags: ['ref', 'text', 'text-file'], positional: ['ref', 'text'] },
  attach: {
    flags: ['ref', 'file', 'text', 'text-file'],
    positional: ['ref'],
    singleUse: ['file']
  },
  react: { flags: ['ref', 'emoji', 'remove'], positional: ['ref', 'emoji'] },
  edit: { flags: ['ref', 'text', 'text-file'], positional: ['ref', 'text'] },
  delete: { flags: ['ref'], positional: ['ref'], destructive: true, aliasVerb: 'rm' }
}

/** Builds static command specs from typed verb registrations and optional native extras. */
export function buildChatAppCommandSpecs(reg: ChatAppSpecRegistration): CommandSpec[] {
  const specs: CommandSpec[] = []
  let insertedExtras = false
  for (const verb of CORE_CHAT_VERBS) {
    if (reg.extraSpecs?.length && reg.extraSpecsBefore === verb) {
      specs.push(...reg.extraSpecs)
      insertedExtras = true
    }
    const config = reg.verbs[verb]
    if (!config) {
      continue
    }
    const shape = CORE_VERB_SHAPES[verb]
    specs.push({
      path: [reg.command, verb],
      ...(shape.destructive ? { destructive: true } : {}),
      ...(shape.aliasVerb ? { aliases: [[reg.command, shape.aliasVerb]] } : {}),
      summary: config.summary,
      usage: config.usage,
      allowedFlags: [...GLOBAL_FLAGS, ...shape.flags, ...(config.extraFlags ?? [])],
      positionalArgs: [...shape.positional],
      ...(shape.singleUse ? { singleUseFlags: [...shape.singleUse] } : {}),
      notes: [...config.notes]
    })
  }
  if (reg.extraSpecs?.length && !insertedExtras) {
    specs.push(...reg.extraSpecs)
  }
  return specs
}
