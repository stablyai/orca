import { realpath } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { ACP_SESSION_OPEN_TIMEOUT_MS, type AcpInstructionsDelivery } from './acp-instructions'
import {
  removeFolderContextFileResolved,
  writeFolderContextFileResolved
} from './acp-folder-context-file'
import { VIBE_AGENT_NAME } from './acp-folder-context-file-vibe'
import { acquireFolderContextSlotChainResolved } from './acp-folder-context-slots'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'

// Vibe builds its system prompt from AGENTS.md files at session open (walk-up from the cwd plus
// $VIBE_HOME/AGENTS.md) and keeps it with the session; new_session discards extra kwargs, so
// sessionMeta cannot carry the text. Every open takes the slot chain for AGENTS.md — in the cwd
// and every ancestor, even with no text — and holds it until the open's undo runs, so two chats
// whose folders nest cannot read each other's instructions. While the whole chain is held no
// other open is mid-flight, so any Orca block still readable in an ancestor's AGENTS.md is
// stale; the open clears the chain deepest-first and refuses to proceed while one remains,
// because Vibe would read it now, through a symlink included, as this chat's instructions.
export const deliverVibeInstructions: AcpInstructionsDelivery = {
  eachStart: false,
  runsWithoutText: true,
  launch: async ({ text }) => ({
    aroundSessionOpen: async (cwd, signal) => {
      // One resolution for the whole open, so the slot keys and the write target cannot diverge.
      // Every fs call races the signal, so an aborted open is really abandoned, not just unwaited.
      const realCwd = await waitForPromiseWithSignal(
        realpath(cwd).catch(() => resolve(cwd)),
        signal
      )
      const release = await acquireFolderContextSlotChainResolved(realCwd, 'AGENTS.md', signal)
      // The in-flight placement, kept so an abort can still finish and undo it before releasing.
      let pending: Promise<unknown> | null = null
      try {
        // Deepest-first over the same chain the slots were taken on: place the text in the cwd,
        // and everywhere else clear a stale block, refusing while one is still readable.
        for (let folder = realCwd; ; folder = dirname(folder)) {
          if (folder === realCwd && text) {
            pending = writeFolderContextFileResolved(realCwd, 'AGENTS.md', VIBE_AGENT_NAME, text)
            const wrote = await waitForPromiseWithSignal(pending, signal)
            // A symlinked or unreadable AGENTS.md stays untouched, and a touchable file that
            // lost every race to a concurrent saver must not open instruction-less.
            if (wrote === 'raced') {
              throw new Error('a save landed on every pass while placing AGENTS.md')
            }
            if (wrote === 'untouched') {
              pending = removeFolderContextFileResolved(realCwd, 'AGENTS.md', VIBE_AGENT_NAME)
              if (!(await waitForPromiseWithSignal(pending, signal))) {
                throw new Error('a stale Mistral Vibe block in AGENTS.md could not be removed')
              }
            }
          } else {
            pending = removeFolderContextFileResolved(folder, 'AGENTS.md', VIBE_AGENT_NAME)
            if (!(await waitForPromiseWithSignal(pending, signal))) {
              throw new Error('a stale Mistral Vibe block in AGENTS.md could not be removed')
            }
          }
          if (dirname(folder) === folder) {
            break
          }
        }
      } catch (error) {
        const abandoned = pending
        if (abandoned === null) {
          release()
        } else {
          // waitForPromiseWithSignal abandons rather than cancels: let the detached call settle,
          // remove what it placed (only this open's block), and only then release — bounded, so a
          // hung fs call cannot wedge the shared slot chain forever. A later open taking the
          // slots meanwhile waits for this cleanup instead of racing it.
          void waitForPromiseWithSignal(
            abandoned
              .catch(() => undefined)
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
        }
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
  })
}
