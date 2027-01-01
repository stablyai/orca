import { getCommandTokenPathBasename } from '../../shell/command-resolution/command-token-scanner'

/** `words` without the CLI's own `subcommand`. A wrapper's argument may be the same word (`env -C computer /opt/perplexity`),
 *  so only the one after the CLI counts. Under another name the CLI can't be told from a wrapper's
 *  arguments, so only the word right after the program counts. */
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
  const index =
    cliIndex !== -1 ? words.indexOf(subcommand, cliIndex + 1) : words[1] === subcommand ? 1 : -1
  return words.filter((_, position) => position !== index)
}
