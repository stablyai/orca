import {
  classifyGitCommand,
  findGitSubcommandIndex
} from '../../../shared/git/commands/git-command-classification'
import { beginGitRefMutation } from '../refs/git-ref-change-signal'

const CHECKPOINT_REFS_PREFIX = 'refs/orca/checkpoints/'

function isOrcaCheckpointUpdateRef(flags: readonly string[], stdin: string | undefined): boolean {
  if (flags.includes('--stdin')) {
    if (!stdin) {
      return false
    }
    const separator = flags.includes('-z') ? '\0' : '\n'
    const records = stdin.split(separator).filter((record) => record.length > 0)
    if (records.length === 0) {
      return false
    }
    return records.every((record) => {
      const ref = record.split(' ')[1] ?? ''
      return ref.startsWith(CHECKPOINT_REFS_PREFIX)
    })
  }
  const positional = flags.filter((flag) => !flag.startsWith('-'))
  return positional.length > 0 && positional[0]!.startsWith(CHECKPOINT_REFS_PREFIX)
}

export function trackGitRefMutation(args: readonly string[], stdin?: string): () => void {
  if (classifyGitCommand(args) === 'read') {
    return () => {}
  }
  const index = findGitSubcommandIndex(args)
  const command = args[index]
  const flags = args.slice(index + 1)
  if (
    [
      'ls-remote',
      'add',
      'update-index',
      'hash-object',
      'write-tree',
      'commit-tree',
      'read-tree'
    ].includes(command) ||
    (command === 'update-ref' && isOrcaCheckpointUpdateRef(flags, stdin)) ||
    (command === 'restore' && flags.includes('--staged')) ||
    (command === 'apply' && flags.includes('--cached')) ||
    (command === 'merge-tree' && flags.includes('--write-tree'))
  ) {
    return () => {}
  }
  return beginGitRefMutation(null)
}
