import type { ComponentFixture } from '../../../component-fixtures/component-fixture'
import { about, narrow, server } from './general-update-settings-test-fixtures'

// An older server that must be updated once by hand; its help opens from the (?) beside its status.

const nextFrame = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 120))
const HELP = 'button[aria-label="About manual update"]'

async function expandServers(frame: HTMLElement): Promise<void> {
  Array.from(frame.querySelectorAll<HTMLButtonElement>('button[aria-expanded]'))
    .find((button) => button.textContent?.trim().startsWith('Servers'))
    ?.click()
  await nextFrame()
}

function oldServer(interact: ComponentFixture['interact']): ComponentFixture {
  const base = about({ state: 'not-available' })
  return {
    ...base,
    store: {
      ...base.store,
      remoteServerUpdates: new Map([
        [
          'env-old',
          server('env-old', 'build-box', 'manual', '1.4.259', {
            isLinuxOrcad: true,
            support: {
              installMode: 'unsupported-headless-serve',
              automatic: false,
              reason: 'updater-unavailable'
            }
          })
        ],
        ['env-1', server('env-1', 'gpu-west', 'available', '1.4.268')]
      ])
    },
    interact
  }
}

export const rest = oldServer(expandServers)
export const restNarrow = narrow(rest)
export const helpOpen = oldServer(async (frame) => {
  await expandServers(frame)
  frame.querySelector<HTMLButtonElement>(HELP)?.click()
  await nextFrame()
})
export const helpOpenNarrow = narrow(helpOpen)
export const keyboardFocus = oldServer(async (frame) => {
  await expandServers(frame)
  frame.querySelector<HTMLButtonElement>(HELP)?.focus()
  await nextFrame()
})
export const updateFocus = oldServer(async (frame) => {
  await expandServers(frame)
  Array.from(frame.querySelectorAll<HTMLButtonElement>('button'))
    .findLast((button) => button.textContent?.trim() === 'Update')
    ?.focus()
  await nextFrame()
})
