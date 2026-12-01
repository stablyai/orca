import { defineFixture } from '../../component-fixtures/component-fixture'
import {
  dragOver,
  generateToggle,
  NarrowPicker,
  NewBot,
  NewBotFromSharedLink,
  openGenerate,
  openPicture,
  paste,
  artPng,
  READY,
  Settings,
  settle,
  stubGeneration,
  stubGeneratorAfterRecheck,
  stubGeneratorChecking,
  stubSignedOutUntilRecheck,
  stubStaleProbe,
  stubUpload
} from '../../component-fixtures/fixture-bot-picture'

export const newIdle = defineFixture({
  width: 560,
  setup: stubUpload,
  render: () => <NewBot />,
  interact: async () => {
    document
      .querySelector<HTMLButtonElement>(
        '[role="dialog"] button.h-6, [role="dialog"] button[data-size="xs"]'
      )
      ?.focus()
    await settle(600)
  }
})

export const newColor = defineFixture({
  width: 560,
  setup: stubUpload,
  render: () => <NewBot />,
  interact: async () => {
    document
      .querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Graphite"]')
      ?.click()
    await settle(600)
  }
})

function wearOutfit(name: string): () => Promise<void> {
  return async () => {
    document.querySelector<HTMLButtonElement>('button[aria-label="Change picture"]')?.click()
    await settle(300)
    document.querySelector<HTMLButtonElement>('button[aria-label="Pink"]')?.click()
    document.querySelector<HTMLButtonElement>('button[aria-label="Outfit"]')?.click()
    await settle(300)
    document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)?.click()
    await settle(600)
  }
}

export const newOutfit = defineFixture({
  width: 560,
  setup: stubUpload,
  render: () => <NewBot />,
  interact: wearOutfit('Detective')
})

export const newReviewer = defineFixture({ ...newOutfit, interact: wearOutfit('Reviewer') })

export const newDrag = defineFixture({
  width: 560,
  setup: stubUpload,
  render: () => <NewBot />,
  interact: dragOver
})

export const newPasted = defineFixture({
  width: 560,
  setup: stubUpload,
  render: () => <NewBot />,
  interact: async () => paste(await artPng())
})

export const errorTooBig = defineFixture({
  width: 560,
  setup: stubUpload,
  render: () => <NewBot />,
  interact: () =>
    paste(new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' }))
})

export const errorType = defineFixture({
  width: 560,
  setup: stubUpload,
  render: () => <NewBot />,
  interact: () => paste(new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' }))
})

export const errorSmall = defineFixture({
  width: 560,
  setup: stubUpload,
  render: () => <NewBot />,
  interact: async () => paste(await artPng(64))
})

export const settingsIdle = defineFixture({
  width: 420,
  setup: stubUpload,
  render: () => <Settings />,
  interact: openPicture
})

export const settingsDrag = defineFixture({
  width: 420,
  setup: stubUpload,
  render: () => <Settings />,
  interact: async (frame) => {
    await openPicture(frame)
    await dragOver()
  }
})

export const settingsSaved = defineFixture({
  width: 420,
  setup: stubUpload,
  render: () => <Settings />,
  interact: async (frame) => {
    await openPicture(frame)
    await paste(await artPng())
  }
})

export const settingsError = defineFixture({
  width: 420,
  setup: stubUpload,
  render: () => <Settings />,
  interact: async (frame) => {
    await openPicture(frame)
    await paste(await artPng(64))
  }
})

export const generateIdle = defineFixture({
  width: 420,
  setup: stubGeneration(READY, 'image'),
  render: () => <Settings />,
  interact: (frame) => openGenerate(frame)
})

export const generateRunning = defineFixture({
  width: 420,
  setup: stubGeneration(READY, 'running'),
  render: () => <Settings />,
  interact: (frame) => openGenerate(frame, 'a friendly orange fox astronaut')
})

export const generateResult = defineFixture({
  width: 420,
  setup: stubGeneration(READY, 'image'),
  render: () => <Settings />,
  interact: (frame) => openGenerate(frame, 'a friendly orange fox astronaut')
})

// Use places the picture as an upload would: Picture updated · Undo.
export const generateUsed = defineFixture({
  width: 420,
  setup: stubGeneration(READY, 'image'),
  render: () => <Settings />,
  interact: async (frame) => {
    await openGenerate(frame, 'a friendly orange fox astronaut')
    ;[...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === 'Use')
      ?.click()
    await settle(600)
  }
})

export const generateFailed = defineFixture({
  width: 420,
  setup: stubGeneration(READY, 'failed'),
  render: () => <Settings />,
  interact: (frame) => openGenerate(frame, 'a friendly orange fox astronaut')
})

export const generateUsageLimit = defineFixture({
  width: 420,
  setup: stubGeneration(READY, 'usage-limit'),
  render: () => <Settings />,
  interact: (frame) => openGenerate(frame, 'a friendly orange fox astronaut')
})

export const generateNoImage = defineFixture({
  width: 420,
  setup: stubGeneration(READY, 'no-image'),
  render: () => <Settings />,
  interact: (frame) => openGenerate(frame, 'me as a superhero')
})

export const generateSignedOut = defineFixture({
  width: 420,
  setup: stubGeneration({ agents: [{ agent: 'codex', status: 'signed-out' }] }, 'image'),
  render: () => <Settings />,
  interact: (frame) => openGenerate(frame)
})

export const generateAgentPicker = defineFixture({
  width: 420,
  setup: stubGeneration(READY, 'image'),
  render: () => <Settings />,
  interact: async (frame) => {
    await openGenerate(frame, 'a friendly orange fox astronaut', { submit: false })
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label^="Generate with"]')
    trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    await settle()
  }
})

export const generateOneAgent = defineFixture({
  width: 420,
  setup: stubGeneration({ agents: [{ agent: 'codex', status: 'ready' }] }, 'image'),
  render: () => <Settings />,
  interact: (frame) => openGenerate(frame, 'a friendly orange fox astronaut')
})

// No image agent on this computer: Generate stays, says so, and offers Check again.
export const generateNoAgent = defineFixture({
  width: 420,
  setup: stubUpload,
  render: () => <Settings />,
  interact: (frame) => openGenerate(frame, 'a tiny violet robot gardener', { submit: false })
})

export const generateChecking = defineFixture({
  width: 420,
  setup: stubGeneratorChecking,
  render: () => <Settings />,
  interact: (frame) => openGenerate(frame)
})

// New bot, opened on its picture; then each Generate state, as the dialog shows it.
export const newOpened = defineFixture({
  width: 560,
  setup: stubGeneration({ agents: [{ agent: 'codex', status: 'ready' }] }, 'image'),
  render: () => <NewBot />,
  interact: openPicture
})

export const newGenerateTyping = defineFixture({
  ...newOpened,
  interact: (frame) => openGenerate(frame, 'a tiny violet robot gardener', { submit: false })
})

export const newGenerateRunning = defineFixture({
  ...newOpened,
  setup: stubGeneration({ agents: [{ agent: 'codex', status: 'ready' }] }, 'running'),
  interact: (frame) => openGenerate(frame, 'a tiny violet robot gardener')
})

export const newGenerateResult = defineFixture({
  ...newOpened,
  interact: (frame) => openGenerate(frame, 'a tiny violet robot gardener')
})

export const newGenerateFailed = defineFixture({
  ...newOpened,
  setup: stubGeneration({ agents: [{ agent: 'codex', status: 'ready' }] }, 'failed'),
  interact: (frame) => openGenerate(frame, 'a tiny violet robot gardener')
})

export const newGenerateNoAgent = defineFixture({
  ...newOpened,
  setup: stubUpload,
  interact: (frame) => openGenerate(frame, 'a tiny violet robot gardener', { submit: false })
})

export const newGenerateChecking = defineFixture({
  ...newOpened,
  setup: stubGeneratorChecking,
  interact: (frame) => openGenerate(frame, 'a tiny violet robot gardener', { submit: false })
})

// Esc in the field goes back to the colors.
export const newGenerateEscaped = defineFixture({
  ...newOpened,
  interact: async (frame) => {
    await openGenerate(frame, 'a tiny violet robot gardener', { submit: false })
    document
      .querySelector('input[aria-label="Picture description"]')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      )
    await settle(400)
  }
})

// The popover at its narrowest: every line stays on one line, aligned with the arrows.
export const narrowOpened = defineFixture({
  width: 320,
  setup: stubUpload,
  render: () => <NarrowPicker />
})

export const narrowFailed = defineFixture({
  ...narrowOpened,
  setup: stubGeneration({ agents: [{ agent: 'codex', status: 'ready' }] }, 'failed'),
  interact: (frame) => openGenerate(frame, 'a tiny violet robot gardener')
})

export const narrowNoAgent = defineFixture({
  ...narrowOpened,
  interact: (frame) => openGenerate(frame, 'a tiny violet robot gardener', { submit: false })
})

export const narrowSignedOut = defineFixture({
  ...narrowOpened,
  setup: stubGeneration({ agents: [{ agent: 'codex', status: 'signed-out' }] }, 'image'),
  interact: (frame) => openGenerate(frame, 'a tiny violet robot gardener', { submit: false })
})

// Stopping a running generation keeps focus inside Generate rather than dropping it to document.body.
export const generateStopped = defineFixture({
  width: 420,
  setup: stubGeneration(READY, 'running'),
  render: () => <Settings />,
  interact: async (frame) => {
    await openGenerate(frame, 'a friendly orange fox astronaut')
    const stop = document.querySelector<HTMLButtonElement>(
      'input[aria-label="Picture description"] ~ button[aria-label="Cancel generating"]'
    )
    stop?.focus()
    stop?.click()
    await settle(200)
  }
})

export const narrowResult = defineFixture({
  ...narrowOpened,
  setup: stubGeneration({ agents: [{ agent: 'codex', status: 'ready' }] }, 'image'),
  interact: (frame) => openGenerate(frame, 'a tiny violet robot gardener')
})

// Driven by hand: Check again finds Codex, then fail, retry, use, cancel.
export const generateRecheckNewBot = defineFixture({
  width: 560,
  setup: stubGeneratorAfterRecheck,
  render: () => <NewBot />
})

export const generateRecheckSettings = defineFixture({
  width: 420,
  setup: stubGeneratorAfterRecheck,
  render: () => <Settings />
})

async function openSharedLinkPicture(): Promise<void> {
  // The dialog shows once the shared bot's picture is read, which can take a while.
  let change: HTMLButtonElement | null = null
  for (let attempt = 0; attempt < 40 && !change; attempt += 1) {
    await settle(50)
    change = document.querySelector<HTMLButtonElement>('button[aria-label="Change picture"]')
  }
  if (!change) {
    throw new Error('"Change picture" did not show within 2 s')
  }
  change.click()
  await settle(400)
}

// New bot from a shared link with the bot's own picture: it opens on that picture, Generate beside Upload.
export const generateSharedLinkNoAgent = defineFixture({
  width: 560,
  setup: stubUpload,
  render: () => <NewBotFromSharedLink />,
  interact: openSharedLinkPicture
})

export const generateSharedLinkReady = defineFixture({
  ...generateSharedLinkNoAgent,
  setup: stubGeneration(READY, 'image')
})

export const generateSharedLinkTyping = defineFixture({
  ...generateSharedLinkReady,
  interact: async () => {
    await openSharedLinkPicture()
    generateToggle()?.click()
    await settle(400)
  }
})

// Codex signed out: the field says so with Check again, which finds it signed in.
export const generateSignedOutRecheck = defineFixture({
  width: 420,
  setup: stubSignedOutUntilRecheck,
  render: () => <Settings />
})

// A slow check started before a run found Codex signed out must not bring Generate back.
export const generateStaleProbe = defineFixture({
  width: 560,
  setup: stubStaleProbe,
  render: () => <NewBot />
})
