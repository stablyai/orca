import { defineMethod } from '../../core'
import { TerminalWake } from '../../../../../shared/rpc-contract/terminal/terminal-wake-params'
import type { RuntimeTerminalWake } from '../../../../../shared/terminal/runtime/runtime-terminal-wake-contracts'

// Candidates are chosen after listing, so the list must not be cut first (live panes would crowd out saved ones).
const WAKE_ALL_LIMIT = Number.MAX_SAFE_INTEGER

/** Starts sleeping and never-started panes in place, headless: what opening each tab would do,
 *  without showing or focusing any window. */
export const TERMINAL_WAKE_METHODS = [
  defineMethod({
    name: 'terminal.wake',
    permission: 'workspace',
    share: 'not-shared',
    params: TerminalWake,
    handler: async (params, { runtime }): Promise<{ wake: RuntimeTerminalWake }> => {
      const handles = params.terminal
        ? [params.terminal]
        : (
            await runtime.listTerminals(params.worktree, WAKE_ALL_LIMIT, {
              includeVisualLayouts: false,
              savedPanes: runtime.savedPaneReads()
            })
          ).terminals
            .filter((terminal) => terminal.state === 'sleeping' || terminal.state === 'not-started')
            .map((terminal) => terminal.handle)
      const results: RuntimeTerminalWake['results'] = []
      // One at a time: each start takes its workspace's spawn lock anyway.
      for (const handle of handles) {
        try {
          results.push(await runtime.wakeTerminal(handle))
        } catch (error) {
          if (params.terminal) {
            throw error
          }
          results.push({
            handle,
            outcome: 'failed',
            error: error instanceof Error ? error.message : String(error)
          })
        }
      }
      return { wake: { results } }
    }
  })
]
