import { expect, it } from 'vitest'
import { buildMobileQuickCommandLaunch } from './quick-commands'

// The text is typed into a live shell, where every line break submits the line before it.
it('types an insert-only multi-line command without a line break that would run it', () => {
  const launch = buildMobileQuickCommandLaunch({
    id: 'clean',
    label: 'Clean',
    action: 'terminal-command',
    command: 'git fetch\r\ngit reset --hard origin/main\ngit clean -fd',
    appendEnter: false
  })

  expect(launch?.options.initialPrompt).toBe(
    'git fetch; git reset --hard origin/main; git clean -fd'
  )
  expect(launch?.options.enter).toBe(false)
})
