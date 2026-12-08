import { defineFixture } from '../../../component-fixtures/component-fixture'
import { at, builder } from './bot-settings-view.test-fixture'
import {
  settle,
  updates,
  agentWith,
  dialogButton,
  inheritedCodexModel,
  closeMenu,
  stepEffort,
  switchToTerra,
  field,
  agentOnCodexListing,
  rowNamed,
  browseCodex,
  pickCodexModel,
  assertSwitchConfirm
} from './bot-settings-agent-switch.test-fixture'

export const agentBrowseOther = { ...agentWith(380), interact: browseCodex }
export const agentBrowseOtherNarrow = { ...agentWith(260), interact: browseCodex }
export const agentSwitchConfirm = { ...agentWith(380), interact: pickCodexModel }
export const agentSwitchConfirmNarrow = { ...agentWith(260), interact: pickCodexModel }
// Cancel leaves the bot as it was: nothing saved.
export const agentSwitchCancel = {
  ...agentWith(380),
  interact: async (frame: HTMLElement) => {
    await pickCodexModel(frame)
    dialogButton('Cancel')?.click()
    await settle(600)
    if (updates.length || document.querySelector('[role="dialog"]')) {
      throw new Error(`Cancel must save nothing: ${JSON.stringify(updates)}`)
    }
  }
}
// Switch saves the agent and the picked model together, in one update.
export const agentSwitchSaves = {
  ...agentWith(380),
  interact: async (frame: HTMLElement) => {
    await pickCodexModel(frame)
    dialogButton('Switch')?.click()
    await settle(800)
    const [saved, ...more] = updates
    if (more.length || saved?.agent !== 'codex' || !saved.launch?.model) {
      throw new Error(`Switch must save agent and model once: ${JSON.stringify(updates)}`)
    }
  }
}
// A model picked with the keyboard asks the same way.
export const agentSwitchEnter = {
  ...agentWith(380),
  interact: async (frame: HTMLElement) => {
    await browseCodex(frame)
    const input = document.querySelector<HTMLElement>('[data-agent-launch-picker] [cmdk-input]')
    for (const key of ['ArrowDown', 'Enter']) {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
      await settle(300)
    }
    await settle(600)
    const title = document.querySelector('[role="dialog"] h2')?.textContent ?? ''
    if (!title.includes('Codex ·') || updates.length) {
      throw new Error(`Enter on a model must ask, naming it, before saving: "${title}"`)
    }
  }
}
// A fresh pane, Enter alone: whatever the confirm names is exactly what Switch saves.
export const agentSwitchEnterFresh = {
  ...at('panel', 'agent', 380, builder, inheritedCodexModel),
  interact: async (frame: HTMLElement) => {
    await browseCodex(frame)
    document
      .querySelector<HTMLElement>('[data-agent-launch-picker] [cmdk-input]')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await settle(800)
    const title = document.querySelector('[role="dialog"] h2')?.textContent ?? ''
    const highlighted = document.querySelector('[cmdk-item][data-selected="true"]')?.textContent
    dialogButton('Switch')?.click()
    await settle(800)
    const named = title.match(/· (.+)\?$/)?.[1]
    const saved = updates[0]?.launch?.model
    if (!title.includes('GPT-5.5') || updates.length !== 1 || saved !== 'gpt-5.5' || !named) {
      throw new Error(`Enter: "${title}" saved ${JSON.stringify(updates)} (row: ${highlighted})`)
    }
    console.log(`[agentSwitchEnterFresh] title="${title}" saved=${JSON.stringify(updates[0])}`)
  }
}
// After Switch: the field reads the new agent and model, saved in one update.
export const agentSwitchSaved = {
  ...agentWith(380),
  interact: async (frame: HTMLElement) => {
    await pickCodexModel(frame)
    dialogButton('Switch')?.click()
    await settle(1000)
    await closeMenu()
    const field = frame.querySelector('[data-agent-launch-picker-trigger]')?.textContent ?? ''
    if (updates.length !== 1 || updates[0].agent !== 'codex' || !field.includes('Codex')) {
      throw new Error(`Switch: field "${field}", saved ${JSON.stringify(updates)}`)
    }
  }
}
// Another model of the bot's own agent: saved at once, no confirm.
export const agentSameAgentPick = {
  ...agentWith(380),
  interact: async (frame: HTMLElement) => {
    await settle()
    frame
      .querySelector<HTMLButtonElement>('[data-agent-launch-picker-trigger]')
      ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    await settle(800)
    document
      .querySelectorAll<HTMLElement>(
        '[data-agent-launch-picker] [cmdk-item]:not([data-disabled="true"])'
      )[1]
      ?.click()
    await settle(800)
    const asked = document.querySelector('[role="dialog"] h2')
    await closeMenu()
    const field = frame.querySelector('[data-agent-launch-picker-trigger]')?.textContent ?? ''
    if (asked || updates.length !== 1 || updates[0].agent || !updates[0].launch?.model) {
      throw new Error(
        `Same agent: asked=${Boolean(asked)} field "${field}" ${JSON.stringify(updates)}`
      )
    }
  }
}
// Right after Switch: the picker stays open on the new agent, now the bot's own.
export const agentAfterSwitch = {
  ...agentWith(380),
  interact: async (frame: HTMLElement) => {
    await switchToTerra(frame)
    const tab = document.querySelector('[role="tab"][aria-selected="true"]')
    if (tab?.getAttribute('aria-label') !== 'Codex' || !field(frame).includes('Codex')) {
      throw new Error(
        `After Switch: tab ${tab?.getAttribute('aria-label')}, field "${field(frame)}"`
      )
    }
  }
}
// Then effort: saved at once on the agent now in use, no confirm, and the field reads it.
export const agentEffortAfterSwitch = {
  ...agentWith(380),
  interact: async (frame: HTMLElement) => {
    await switchToTerra(frame)
    await stepEffort(2)
    await settle(600)
    const [, ...after] = updates
    const asked = document.querySelector('[role="dialog"] h2')
    if (
      asked ||
      !after.length ||
      after.some((saved) => saved.agent || !saved.launch?.options?.effort) ||
      field(frame).split(' · ').length < 3
    ) {
      throw new Error(`Effort after Switch: asked=${Boolean(asked)} ${JSON.stringify(updates)}`)
    }
    console.log(`[agentEffortAfterSwitch] field="${field(frame)}" ${JSON.stringify(updates)}`)
  }
}
// Effort set while only browsing rides along with the model pick: one update, agent + model + effort.
export const agentEffortCarried = {
  ...agentWith(380),
  interact: async (frame: HTMLElement) => {
    await browseCodex(frame)
    await stepEffort(2)
    if (updates.length) {
      throw new Error(`Browsing must save nothing: ${JSON.stringify(updates)}`)
    }
    document
      .querySelectorAll<HTMLElement>(
        '[data-agent-launch-picker] [cmdk-item]:not([data-disabled="true"])'
      )[1]
      ?.click()
    await settle(800)
    dialogButton('Switch')?.click()
    await settle(1200)
    const [saved, ...more] = updates
    if (
      more.length ||
      saved?.agent !== 'codex' ||
      !saved.launch?.model ||
      !saved.launch.options?.effort
    ) {
      throw new Error(`Switch must carry agent, model and effort once: ${JSON.stringify(updates)}`)
    }
    console.log(`[agentEffortCarried] ${JSON.stringify(updates)}`)
  }
}

// Codex lists no models: its pane offers its defaults; effort set there shows on the pane.
export const agentDefaultsWithEffort = {
  ...agentOnCodexListing('empty'),
  interact: async (frame: HTMLElement) => {
    await browseCodex(frame)
    await stepEffort(2)
    const pane = document.querySelector('[data-agent-launch-picker]')
    if (
      !rowNamed('Use Codex defaults') ||
      !pane?.textContent?.includes('Codex has no available models.') ||
      !pane.textContent.includes('Low') ||
      updates.length
    ) {
      throw new Error(
        `Defaults row: ${Boolean(rowNamed('Use Codex defaults'))} ${JSON.stringify(updates)}`
      )
    }
  }
}
// Then the defaults row: the agent-only confirm; Switch saves the agent with that effort, no model.
const pickDefaultsWithEffort = async (frame: HTMLElement): Promise<void> => {
  await agentDefaultsWithEffort.interact(frame)
  rowNamed('Use Codex defaults')?.click()
  await settle(800)
  assertSwitchConfirm(false)
}
export const agentDefaultsEffortConfirm = {
  ...agentOnCodexListing('empty'),
  interact: async (frame: HTMLElement) => {
    await pickDefaultsWithEffort(frame)
    const title = document.querySelector('[role="dialog"] h2')?.textContent
    if (title !== 'Switch Bot builder to Codex?' || updates.length) {
      throw new Error(`Defaults confirm: "${title}" ${JSON.stringify(updates)}`)
    }
    // The picker closed with the pick, so the shot takes the whole window for the dialog.
    document.documentElement.dataset.fixtureClip = JSON.stringify({
      x: 0,
      y: 0,
      width: window.innerWidth,
      height: window.innerHeight
    })
  }
}
export const agentDefaultsEffortSaved = {
  ...agentOnCodexListing('empty'),
  interact: async (frame: HTMLElement) => {
    await pickDefaultsWithEffort(frame)
    dialogButton('Switch')?.click()
    await settle(1200)
    const [saved, ...more] = updates
    if (
      more.length ||
      saved?.agent !== 'codex' ||
      saved.launch?.model ||
      saved.launch?.options?.effort !== 'low'
    ) {
      throw new Error(`Defaults must carry agent and effort, no model: ${JSON.stringify(updates)}`)
    }
    console.log(`[agentDefaultsEffortSaved] field="${field(frame)}" ${JSON.stringify(updates)}`)
  }
}
export const agentDefaultsEffortCancel = {
  ...agentOnCodexListing('empty'),
  interact: async (frame: HTMLElement) => {
    await pickDefaultsWithEffort(frame)
    dialogButton('Cancel')?.click()
    await settle(600)
    if (
      updates.length ||
      !field(frame).includes('Claude') ||
      document.querySelector('[role="dialog"]')
    ) {
      throw new Error(`Cancel must retain the original agent: ${JSON.stringify(updates)}`)
    }
  }
}
// A failed read offers a retry, not the defaults row.
export const agentCatalogFailed = {
  ...agentOnCodexListing('failed'),
  interact: async (frame: HTMLElement) => {
    await browseCodex(frame)
    await settle(1500)
    const pane = document.querySelector('[data-agent-launch-picker]')
    const retry = [...(pane?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent === 'Retry'
    )
    if (
      !pane?.textContent?.includes('Could not load Codex models.') ||
      !retry ||
      rowNamed('Use Codex defaults') ||
      updates.length
    ) {
      throw new Error('A failed read must show its error and Retry without a defaults row or save')
    }
  }
}
const returnToEditedDefaults = async (frame: HTMLElement): Promise<void> => {
  await agentDefaultsWithEffort.interact(frame)
  for (const label of ['Claude', 'Codex']) {
    const tab = document.querySelector<HTMLElement>(`[role="tab"][aria-label="${label}"]`)
    if (!tab) {
      throw new Error(`Missing ${label} tab`)
    }
    tab.click()
    await settle(800)
    if (tab.getAttribute('aria-selected') !== 'true') {
      throw new Error(`Did not browse ${label}`)
    }
  }
  if (
    !document.querySelector('[data-agent-launch-picker]')?.textContent?.includes('Low') ||
    !rowNamed('Use Codex defaults') ||
    updates.length
  ) {
    throw new Error('Returning to the pane must retain Low effort without saving')
  }
}
export const agentDefaultsEffortTabReturn = {
  ...agentOnCodexListing('empty'),
  interact: returnToEditedDefaults
}
export const agentDefaultsEffortTabReturnSaved = {
  ...agentOnCodexListing('empty'),
  interact: async (frame: HTMLElement) => {
    await returnToEditedDefaults(frame)
    rowNamed('Use Codex defaults')?.click()
    await settle(800)
    assertSwitchConfirm(false)
    dialogButton('Switch')?.click()
    await settle(1200)
    const saved = updates[0]
    if (
      updates.length !== 1 ||
      saved?.agent !== 'codex' ||
      saved.launch?.model ||
      saved.launch?.options?.effort !== 'low'
    ) {
      throw new Error(
        `Tab return must save exactly the authored effort: ${JSON.stringify(updates)}`
      )
    }
  }
}
// Search's Codex row only shows Codex's models, as the rail does: no confirm, nothing saved.
export const agentSearchBrowse = defineFixture({
  ...agentWith(380),
  interact: async (frame: HTMLElement) => {
    await settle()
    frame
      .querySelector<HTMLButtonElement>('[data-agent-launch-picker-trigger]')
      ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    await settle(800)
    const input = document.querySelector<HTMLInputElement>(
      '[data-agent-launch-picker] [cmdk-input]'
    )
    if (input) {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      set?.call(input, 'Codex')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await settle(800)
    const row = [
      ...document.querySelectorAll<HTMLElement>('[data-agent-launch-picker] [cmdk-item]')
    ].find((item) => item.textContent?.trim().startsWith('Codex'))
    row?.click()
    await settle(800)
    const tab = document.querySelector('[role="tab"][aria-selected="true"]')
    const asked = document.querySelector('[role="dialog"] h2')
    if (!row || asked || updates.length || tab?.getAttribute('aria-label') !== 'Codex') {
      throw new Error(
        `Search browse: row=${Boolean(row)} asked=${Boolean(asked)} tab=${tab?.getAttribute('aria-label')} ${JSON.stringify(updates)}`
      )
    }
  }
})
