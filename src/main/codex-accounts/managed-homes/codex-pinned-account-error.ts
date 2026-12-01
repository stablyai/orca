/** Why a launch pinned to a saved Codex account (a bot's) cannot start; it never falls back to another account. */
export type CodexPinnedAccountProblem = 'missing' | 'wsl' | 'untrusted'

export class CodexPinnedAccountUnavailableError extends Error {
  constructor(
    readonly accountId: string,
    readonly problem: CodexPinnedAccountProblem
  ) {
    super(
      problem === 'missing'
        ? `The Codex account ${accountId} assigned to this chat is no longer saved in Orca. Pick another account for the bot, or start a new chat.`
        : problem === 'wsl'
          ? `The Codex account ${accountId} assigned to this chat runs in WSL; only host accounts can be assigned.`
          : `The Codex account ${accountId} assigned to this chat has an unusable home folder. Sign in to it again in Orca.`
    )
    this.name = 'CodexPinnedAccountUnavailableError'
  }
}
