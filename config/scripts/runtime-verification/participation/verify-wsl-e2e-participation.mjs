import { verifyPlaywrightParticipation } from './verify-playwright-participation.mjs'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const WSL_TEST_TITLES = [
  'tab-bar + menu launches an agent inside WSL @tab-bar-agent-launch-golden'
]

const WSL_PROJECT_MOVE_TITLES = ['moves its worktree out of the distro @wsl-project-move-golden']

export function verifyWslParticipation(report) {
  verifyPlaywrightParticipation(report, { titles: WSL_TEST_TITLES, label: 'WSL' })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = JSON.parse(readFileSync(process.argv[2], 'utf8'))
  if (process.argv.includes('--project-move')) {
    verifyPlaywrightParticipation(report, {
      titles: WSL_PROJECT_MOVE_TITLES,
      label: 'WSL project move',
      repetitions: 1
    })
    console.log('The WSL project move passed without skips or retries.')
  } else {
    verifyWslParticipation(report)
    console.log('The retained WSL launch scenario passed three times without skips or retries.')
  }
}
