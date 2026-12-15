// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { TerminalQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import { ConfirmationDialogContext } from '../../dismiss/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '../../ui/tooltip'
import { TabGroupStripActions } from './TabGroupStripActions'

const declineConfirmation = async () => false

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it.each([10, 100])(
  'skips host and command projection in floating splits with %i saved commands',
  (count) => {
    let catalogReads = 0
    let commandVisits = 0
    const commands: TerminalQuickCommand[] = Array.from({ length: count }, (_, index) => ({
      get id() {
        commandVisits++
        return `command-${index}`
      },
      label: 'Hello',
      command: 'echo hello',
      appendEnter: true,
      scope: { type: 'global' }
    }))
    useAppStore.setState({
      settings: {
        ...getDefaultSettings('/fixture'),
        get terminalQuickCommands() {
          catalogReads++
          return commands
        }
      },
      repos: [{ id: 'repo', path: '/fixture', displayName: 'Fixture', badgeColor: '', addedAt: 0 }]
    })
    catalogReads = 0
    commandVisits = 0

    function mountStrips(worktreeId: string, splits: number) {
      return render(
        <ConfirmationDialogContext.Provider value={declineConfirmation}>
          <TooltipProvider>
            {Array.from({ length: splits }, (_, index) => (
              <TabGroupStripActions
                key={index}
                worktreeId={worktreeId}
                groupId={`group-${index}`}
                isFocused={false}
                hasSplitGroups
              />
            ))}
          </TooltipProvider>
        </ConfirmationDialogContext.Provider>
      )
    }

    mountStrips(FLOATING_TERMINAL_WORKTREE_ID, 10).unmount()
    expect([catalogReads, commandVisits]).toEqual([0, 0])

    mountStrips('repo::/fixture', 1)
    expect([catalogReads, commandVisits]).toEqual([3, count])
  }
)
