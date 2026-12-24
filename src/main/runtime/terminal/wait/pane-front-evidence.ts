import { hasControllingTty } from '../../../../shared/terminal/pty/native-process/posix-controlling-terminal'
import { readSelectedRows } from '../../../../shared/agent-hook-listener/presence/tmux-host-attachment-probe'

/** `in-front`: the pane's foreground job is this process or runs it, as `sudo` does on a pty of its own.
 *  `detached`: its ancestry never enters the pane (tmux, GNU screen, an orphan), which nothing undoes. */
export type PaneFrontEvidence = 'in-front' | 'detached' | 'unproven'

const MAX_ANCESTRY_DEPTH = 32

/** Reads only the pane's root and the process's own ancestors, one row each. A shell at its prompt
 *  also counts as running its background jobs; callers rule it out first. */
export async function readPaneFrontEvidence(
  rootPid: number,
  agentPid: number
): Promise<PaneFrontEvidence> {
  try {
    const [root] = await readSelectedRows([rootPid])
    let [row] = await readSelectedRows([agentPid])
    if (!root || !hasControllingTty(root.tty) || !row) {
      return 'unproven'
    }
    // A job stopped or backgrounded on its own terminal is not in front, whatever runs that terminal.
    const holdsOwnTerminal = row.pgid === row.tpgid
    for (let depth = 0; row && depth < MAX_ANCESTRY_DEPTH; depth++) {
      if (row.tty === root.tty && row.pgid === root.tpgid) {
        return holdsOwnTerminal ? 'in-front' : 'unproven'
      }
      if (row.pid === rootPid) {
        return 'unproven'
      }
      if (row.ppid <= 1) {
        return 'detached'
      }
      row = row.ppid === rootPid ? root : (await readSelectedRows([row.ppid]))[0]
    }
  } catch {
    // An unreadable ancestor proves nothing.
  }
  return 'unproven'
}
