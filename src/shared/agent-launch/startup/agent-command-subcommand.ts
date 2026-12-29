import { getCommandTokenPathBasename } from '../../shell/command-resolution/command-token-scanner'

/** `words` without the CLI's own `subcommand`. A wrapper's argument may be the same word (`env -C computer /opt/perplexity`),
 *  so only the one after the CLI counts; under another name, the CLI is taken to be the program. */
export function withoutAgentSubcommand(
  words: readonly string[],
  cli: string,
  subcommand: string
): string[] {
  const cliIndex = words.findIndex(
    (word) =>
      getCommandTokenPathBasename(word)
        .toLowerCase()
        .replace(/\.(exe|cmd)$/, '') === cli
  )
  const index = words.indexOf(subcommand, Math.max(cliIndex, 0) + 1)
  return words.filter((_, position) => position !== index)
}
