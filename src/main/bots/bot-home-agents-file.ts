import { withKeptOrcaBlock } from '../acp/launch/acp-folder-context-file'

/** The part of a bot home filesystem an AGENTS.md save needs. */
type BotAgentsFileFs = {
  readText(path: string): Promise<string | null>
  replaceTextIfUnchanged(path: string, expected: string | null, text: string): Promise<boolean>
}

// A Doubao start that keeps rewriting the file wins every pass it lands in; the next save retries.
const AGENTS_SAVE_PASSES = 3

/** Rewrites `AGENTS.md` from the text it holds. A Doubao chat keeps its standing instructions in
 *  that file's Orca block and rereads it on every turn, so while the bot runs on Doubao the block
 *  stays; a bot that moved to another agent drops it, since nothing in its home reads it any more.
 *  The save goes in whole and only over the text it was built from, so a Doubao start landing
 *  meanwhile keeps its block and the next pass builds on it. */
export async function writeBotAgentsFile(
  fs: BotAgentsFileFs,
  path: string,
  text: string,
  keepOrcaBlock: boolean
): Promise<void> {
  for (let pass = 0; pass < AGENTS_SAVE_PASSES; pass++) {
    const existing = await fs.readText(path)
    const next = keepOrcaBlock ? withKeptOrcaBlock(existing, text) : text
    if (existing === next || (await fs.replaceTextIfUnchanged(path, existing, next))) {
      return
    }
  }
}
