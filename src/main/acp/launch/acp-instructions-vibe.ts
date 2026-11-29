import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { AcpInstructionsDelivery } from './acp-instructions'
import { ACP_SESSION_OPEN_TIMEOUT_MS } from './acp-session-open'
import {
  removeFolderContextFileResolved,
  writeFolderContextFileResolved
} from './acp-folder-context-file'
import { VIBE_AGENT_NAME } from './acp-folder-context-file-vibe'
import { acquireFolderContextSlotChainForDirs, folderChainDirs } from './acp-folder-context-slots'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'

// Vibe builds its system prompt from AGENTS.md files at session open (walk-up from the cwd plus
// $VIBE_HOME/AGENTS.md) and keeps it with the session; new_session discards extra kwargs, so
// sessionMeta cannot carry the text. Every open takes the slot chain for AGENTS.md — in the cwd,
// every ancestor, and $VIBE_HOME, even with no text — and holds it until the open's undo runs,
// so two chats cannot read each other's instructions. While the whole chain is held no other
// open is mid-flight, so any Orca block still readable in one of those AGENTS.md files is stale;
// the open clears the chain and refuses to proceed while one remains, because Vibe would read
// it now, through a symlink included, as this chat's instructions.
export const deliverVibeInstructions: AcpInstructionsDelivery = {
  eachStart: false,
  runsWithoutText: true,
  launch: async ({ text, env }) => {
    // The child env always pins VIBE_HOME (default ~/.vibe); its AGENTS.md is read at open too.
    const vibeHome = env.VIBE_HOME
    return {
      aroundSessionOpen: async (cwd, signal) => {
        // One resolution per folder for the whole open, so the slot keys and the write target
        // cannot diverge. Every fs call races the signal, so an aborted open is really
        // abandoned, not just unwaited.
        const realCwd = await waitForPromiseWithSignal(
          realpath(cwd).catch(() => resolve(cwd)),
          signal
        )
        const realVibeHome = vibeHome
          ? await waitForPromiseWithSignal(
              realpath(vibeHome).catch(() => resolve(vibeHome)),
              signal
            )
          : null
        const extraDirs = realVibeHome ? [realVibeHome] : []
        const chainDirs = folderChainDirs(realCwd, extraDirs)
        const release = await acquireFolderContextSlotChainForDirs(chainDirs, 'AGENTS.md', signal)
        // Places the text in the cwd, and everywhere else clears a stale block, refusing while
        // one is still readable. The raw fs calls are kept so an abort can still wait for the
        // detached ones and undo what they placed before releasing.
        const rawCalls: Promise<unknown>[] = []
        const placeOrClear = (folder: string): Promise<void> => {
          if (folder === realCwd && text) {
            const placing = writeFolderContextFileResolved(
              realCwd,
              'AGENTS.md',
              VIBE_AGENT_NAME,
              text
            )
            rawCalls.push(placing)
            return (async () => {
              const wrote = await waitForPromiseWithSignal(placing, signal)
              // A touchable file that lost every race to a concurrent saver must not open
              // instruction-less.
              if (wrote === 'raced') {
                throw new Error('a save landed on every pass while placing AGENTS.md')
              }
              if (wrote === 'untouched') {
                // The write left AGENTS.md as the user's (a symlink or unreadable bytes). A
                // stale Orca block behind it would become this chat's instructions, so clear
                // it first — and if none remains, the open would still start without the
                // chat's standing instructions: refuse rather than open silently without them.
                const clearing = removeFolderContextFileResolved(
                  realCwd,
                  'AGENTS.md',
                  VIBE_AGENT_NAME
                )
                rawCalls.push(clearing)
                if (!(await waitForPromiseWithSignal(clearing, signal))) {
                  throw new Error('a stale Mistral Vibe block in AGENTS.md could not be removed')
                }
                throw new Error(
                  'AGENTS.md could not be written, so the chat would start without its standing instructions'
                )
              }
            })()
          }
          const clearing = removeFolderContextFileResolved(folder, 'AGENTS.md', VIBE_AGENT_NAME)
          rawCalls.push(clearing)
          return waitForPromiseWithSignal(clearing, signal).then((removed) => {
            if (!removed) {
              throw new Error('a stale Mistral Vibe block in AGENTS.md could not be removed')
            }
          })
        }
        // Every slot in the chain is already held, so no other open can touch these files and
        // the per-folder passes are independent — run them together.
        try {
          await Promise.all(chainDirs.map((folder) => placeOrClear(folder)))
        } catch (error) {
          // waitForPromiseWithSignal abandons rather than cancels: let the detached calls settle,
          // remove what they placed (only this open's block), and only then release — bounded, so
          // a hung fs call cannot wedge the shared slot chain forever. A later open taking the
          // slots meanwhile waits for this cleanup instead of racing it.
          void waitForPromiseWithSignal(
            Promise.allSettled(rawCalls)
              .then(() =>
                removeFolderContextFileResolved(
                  realCwd,
                  'AGENTS.md',
                  VIBE_AGENT_NAME,
                  text || undefined
                )
              )
              .catch(() => undefined),
            AbortSignal.timeout(ACP_SESSION_OPEN_TIMEOUT_MS)
          )
            .finally(release)
            // The bound firing rejects this chain and nobody awaits it; swallow it here.
            .catch(() => undefined)
          throw error
        }
        return async () => {
          try {
            // The undo never races the caller's signal — after an abort it must still run — but it
            // is bounded on its own, so a hung fs call cannot wedge the shared slot chain forever.
            // It removes only this open's block, so a pass that outlives the bound cannot strip a
            // block a later open placed after the slots freed — unless that later open placed the
            // same text, which makes the blocks byte-identical; vibe reads AGENTS.md only at open,
            // so the later chat is unaffected either way.
            if (
              text &&
              !(await waitForPromiseWithSignal(
                removeFolderContextFileResolved(realCwd, 'AGENTS.md', VIBE_AGENT_NAME, text),
                AbortSignal.timeout(ACP_SESSION_OPEN_TIMEOUT_MS)
              ))
            ) {
              throw new Error('the Mistral Vibe block in AGENTS.md could not be removed')
            }
          } finally {
            release()
          }
        }
      }
    }
  }
}
