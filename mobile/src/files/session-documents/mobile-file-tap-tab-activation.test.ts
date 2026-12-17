import { expect, it } from 'vitest'
import { scheduleOpenedWorktreeTabActivation } from './mobile-file-tap-tab-activation'

it('waits for the editor tab when a diff for the same file is already published', async () => {
  const relativePath = 'src/config.ts'
  const diff = { id: 'diff-tab', relativePath, mode: 'diff' as const }
  const editor = { id: 'editor-tab', relativePath, mode: 'edit' as const }
  const tabs: (typeof diff | typeof editor)[] = [diff]
  const scheduled: (() => void)[] = []
  let activeId = 'source-terminal'

  scheduleOpenedWorktreeTabActivation(
    {
      fetchSessionTabs: async () => {},
      getSessionTabs: () => tabs,
      getActiveSessionTabId: () => activeId,
      getActivationState: (activated) => ({
        activated,
        activationSeq: 1,
        latestActivationSeq: 1,
        sourceTerminalHandle: 'terminal-1',
        activeTerminalHandle: 'terminal-1',
        activeTabType: activeId === 'source-terminal' ? 'terminal' : 'file'
      }),
      switchSessionTab: (tab) => {
        activeId = tab.id
      },
      scheduleDelayedAction: (callback) => scheduled.push(callback)
    },
    relativePath
  )

  scheduled[0]!()
  await Promise.resolve()
  expect(activeId).toBe('source-terminal')

  tabs.push(editor)
  scheduled[1]!()
  await Promise.resolve()
  expect(activeId).toBe('editor-tab')
})
