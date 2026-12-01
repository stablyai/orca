// Long descriptions and closing the popover mid-run: closing cancels the run and leaves everything
// outside the popover unchanged.
import { defineFixture } from '../../component-fixtures/component-fixture'
import {
  NewBot,
  openGenerate,
  openPicture,
  READY,
  Settings,
  settle,
  generateToggle,
  stubGeneration,
  typeDescription
} from '../../component-fixtures/fixture-bot-picture'

const LONG_DESCRIPTION =
  'A friendly orange fox astronaut in a round glass helmet, floating past a ringed planet, with a ' +
  'tiny wrench in one paw, soft pastel stars behind, and a mission patch shaped like an acorn on its ' +
  'chest, drawn in a clean flat sticker style with a thick white outline'

/** Closes the picker as a click on its picture does; the run is canceled. */
async function closePicture(frame: HTMLElement): Promise<void> {
  await openPicture(frame)
  await settle(400)
}

export const generateLongDescription = defineFixture({
  width: 420,
  setup: stubGeneration(READY, 'image'),
  render: () => <Settings />,
  interact: (frame) => openGenerate(frame, LONG_DESCRIPTION, { submit: false })
})

export const generateClosedCancels = defineFixture({
  width: 420,
  setup: stubGeneration(READY, 'running'),
  render: () => <Settings />,
  interact: async (frame) => {
    await openGenerate(frame, 'a friendly orange fox astronaut')
    await closePicture(frame)
  }
})

/** New bot's picture button opens and closes its picker. */
async function toggleNewPicture(): Promise<void> {
  document
    .querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Change picture"]')
    ?.click()
  await settle(400)
}

async function generateInNewBot(description: string): Promise<void> {
  await toggleNewPicture()
  generateToggle()?.click()
  await settle(400)
  await typeDescription(description)
}

async function submitGenerate(): Promise<void> {
  document.querySelector<HTMLButtonElement>('button[aria-label="Generate picture"]')?.click()
  await settle(600)
}

export const newGenerateClosedCancels = defineFixture({
  width: 560,
  setup: stubGeneration(READY, 'running'),
  render: () => <NewBot />,
  interact: async () => {
    await generateInNewBot('a friendly orange fox astronaut')
    await submitGenerate()
    await toggleNewPicture()
  }
})
