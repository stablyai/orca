import { useAppStore } from '@/store'
import {
  readLocalRuntimeCapabilitiesOrUnknown,
  setLocalRuntimeCapabilitiesForTests
} from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { getAgentSessionOptionLaunchCatalog } from '../../../../../shared/agent-session/options/agent-session-option-catalog'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { Bot } from '../../../../../shared/bot-types'
import { at, builder, showSaved } from './bot-settings-view.test-fixture'

export const settle = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms))
/** Claude and Codex detected on this computer, as New bot's fixtures seed them. */
function seedAgents(listing?: 'empty' | 'failed'): () => void {
  const capabilities = readLocalRuntimeCapabilitiesOrUnknown()
  const agents: TuiAgent[] = ['claude', 'codex']
  setLocalRuntimeCapabilitiesForTests([STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY])
  useAppStore.setState({
    detectedAgentIds: agents,
    localDetectedAgentIdsByContext: { host: agents, 'host\u0000all-agents': agents },
    ensureDetectedAgents: async () => agents,
    isDetectingAgents: false
  })
  // Records what the switch saves; bots.update answers with the updated bot.
  updates.length = 0
  const call = window.api.runtime.call
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async (args: {
      method: string
      params?: { agent?: TuiAgent; updates?: Partial<Bot> }
    }) => {
      if (
        args.method === 'agentSession.modelCatalog' &&
        args.params?.agent === 'codex' &&
        listing
      ) {
        if (listing === 'failed') {
          throw new Error('Listing failed')
        }
        return { ok: true, result: { origin: 'probe', models: [], fetchedAt: Date.now() } }
      }
      if (args.method !== 'bots.update') {
        return call(args)
      }
      const saved = args.params?.updates
      if (!saved) {
        throw new Error('Fixture bot update is missing changes')
      }
      updates.push(saved)
      showSaved?.(saved)
      return { ok: true, result: { bot: { ...builder, ...saved } } }
    }
  })
  return () => setLocalRuntimeCapabilitiesForTests(capabilities)
}
export const updates: Partial<Bot>[] = []
/** The agent picker open on another agent's tab: its models show, nothing saved and no confirm. */
export async function browseCodex(frame: HTMLElement): Promise<void> {
  await settle()
  frame
    .querySelector<HTMLButtonElement>('[data-agent-launch-picker-trigger]')
    ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  await settle(800)
  document.querySelector<HTMLElement>('[role="tab"][aria-label="Codex"]')?.click()
  await settle(800)
  if (
    document.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('aria-label') !==
    'Codex'
  ) {
    throw new Error('The picker must open the Codex pane')
  }
}
/** Then a model of that agent: the switch confirm, naming the agent and model. */
export async function pickCodexModel(frame: HTMLElement): Promise<void> {
  await browseCodex(frame)
  document
    .querySelectorAll<HTMLElement>(
      '[data-agent-launch-picker] [cmdk-item]:not([data-disabled="true"])'
    )[1]
    ?.click()
  await settle(800)
  assertSwitchConfirm(true)
}
export const agentWith = (width: number) =>
  at('panel', 'agent', width, builder, () => withCodexListing(undefined)())

export const dialogButton = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (button) => button.textContent?.trim() === label
  )

export function assertSwitchConfirm(withModel: boolean): void {
  const title = document.querySelector('[role="dialog"] h2')?.textContent ?? ''
  const named = withModel
    ? title.startsWith('Switch Bot builder to Codex · ')
    : title === 'Switch Bot builder to Codex?'
  if (!named || !dialogButton('Cancel') || !dialogButton('Switch') || updates.length) {
    throw new Error(
      `Expected an unsaved switch confirmation: "${title}" ${JSON.stringify(updates)}`
    )
  }
}

export const inheritedCodexModel = () => {
  const cleanup = withCodexListing(undefined)()
  useAppStore.setState((state) =>
    state.settings
      ? { settings: { ...state.settings, agentLaunchChoices: { codex: { model: 'gpt-5.5' } } } }
      : {}
  )
  return cleanup
}

export const closeMenu = async (): Promise<void> => {
  document.activeElement?.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
  )
  await settle(500)
}

export const stepEffort = async (steps: number): Promise<void> => {
  const slider = document.querySelector<HTMLElement>('[data-agent-launch-picker] [role="slider"]')
  if (!slider) {
    throw new Error('The effort slider must be present')
  }
  slider.focus()
  for (let i = 0; i < steps; i += 1) {
    slider?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await settle(300)
  }
}
export const switchToTerra = async (frame: HTMLElement): Promise<void> => {
  await pickCodexModel(frame)
  dialogButton('Switch')?.click()
  await settle(1200)
}
export const field = (frame: HTMLElement) =>
  frame.querySelector('[data-agent-launch-picker-trigger]')?.textContent ?? ''

const codexSeed = getAgentSessionOptionLaunchCatalog('codex')
const codexSeedModels = codexSeed?.models
const withCodexListing = (listing: 'empty' | 'failed' | undefined) => () => {
  if (codexSeed?.models !== codexSeedModels) {
    throw new Error('A previous fixture left the model catalog changed')
  }
  // As an agent with no built-in models (OpenCode, say): only its host's listing names any.
  Reflect.set(codexSeed ?? {}, 'models', listing ? [] : codexSeedModels)
  const cleanup = seedAgents(listing)
  return () => {
    cleanup()
    Reflect.set(codexSeed ?? {}, 'models', codexSeedModels)
    updates.length = 0
  }
}
export const agentOnCodexListing = (listing: 'empty' | 'failed') =>
  at('panel', 'agent', 380, builder, withCodexListing(listing))
export const rowNamed = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[data-agent-launch-picker] [role="menuitem"]')].find(
    (row) => row.textContent?.includes(label)
  )
