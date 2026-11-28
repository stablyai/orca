import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { ACP_SESSION_OPEN_TIMEOUT_MS, type AcpInstructionsDelivery } from './acp-instructions'
import {
  VIBE_AGENT_NAME,
  removeFolderContextFileResolved,
  writeFolderContextFileResolved
} from './acp-folder-context-file'
import { acquireFolderContextSlotChainResolved } from './acp-folder-context-slots'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'

// Vibe builds its system prompt from AGENTS.md files at session open (walk-up from the cwd plus
// $VIBE_HOME/AGENTS.md) and keeps it with the session; new_session discards extra kwargs, so
// sessionMeta cannot carry the text. Every open takes the slot chain for AGENTS.md — in the cwd
// and every ancestor, even with no text — and holds it until the open returns, so two chats whose
// folders nest cannot read each other's instructions. An open with no text first clears a block an
// earlier open's failed cleanup left behind, and no open proceeds while one remains: Vibe reads
// AGENTS.md now, so it would become this chat's instructions.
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
      try {
        if (text) {
          await waitForPromiseWithSignal(
            writeFolderContextFileResolved(realCwd, 'AGENTS.md', VIBE_AGENT_NAME, text),
            signal
          )
        }
        if (
          !text &&
          !(await waitForPromiseWithSignal(
            removeFolderContextFileResolved(realCwd, 'AGENTS.md', VIBE_AGENT_NAME),
            signal
          ))
        ) {
          throw new Error('a stale Mistral Vibe block in AGENTS.md could not be removed')
        }
      } catch (error) {
        release()
        throw error
      }
      return async () => {
        try {
          // The undo never races the caller's signal — after an abort it must still run — but it
          // is bounded on its own, so a hung fs call cannot wedge the shared slot chain forever.
          if (
            text &&
            !(await waitForPromiseWithSignal(
              removeFolderContextFileResolved(realCwd, 'AGENTS.md', VIBE_AGENT_NAME),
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
