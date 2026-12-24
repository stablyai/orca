// The bot picture picker as fixtures frame it: a sample bot, upload and image-agent stubs, New bot and
// Settings around the picker, and the steps that open its description field.
import { stubBots } from './fixture-bots'
import type { Bot } from '../../../shared/bot-types'
import type {
  AvatarGenerationApi,
  AvatarGenerationCapability,
  AvatarImageAgent
} from '../../../shared/avatar-generation/avatar-generation-contract'
import { useAppStore } from '@/store'
import { useBotPictureSetting } from '@/components/settings/bots/use-bot-picture-setting'
import { BotPictureButton } from '@/components/bots/avatars/BotPictureButton'
import { NewBotDialog } from '@/components/bots/create/NewBotDialog'
import { resetAvatarRequestsForTests } from '@/components/bots/avatars/avatar-generation-requests'
import { refreshAvatarCapability } from '@/components/bots/avatars/avatar-generation-capability-store'

export const perf: Bot = {
  id: 'perf',
  name: 'Perf Manager',
  hostId: 'local',
  folder: 'perf',
  folderWorkspaceId: 'fw-perf',
  agent: 'claude',
  avatar: 'mascot:D1',
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: { appId: 'A1', teamId: 'T1' },
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}

// Original art drawn here: a cat face on a warm gradient, `size` px square.
export async function artPng(size = 512): Promise<File> {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const c = canvas.getContext('2d')!
  const s = size / 512
  const g = c.createLinearGradient(0, 0, size, size)
  g.addColorStop(0, '#ffd8a8')
  g.addColorStop(1, '#ff8f6b')
  c.fillStyle = g
  c.fillRect(0, 0, size, size)
  c.fillStyle = '#2b2d42'
  c.beginPath()
  c.arc(256 * s, 300 * s, 150 * s, 0, Math.PI * 2)
  c.moveTo(140 * s, 210 * s)
  c.lineTo(170 * s, 90 * s)
  c.lineTo(230 * s, 170 * s)
  c.moveTo(372 * s, 210 * s)
  c.lineTo(342 * s, 90 * s)
  c.lineTo(282 * s, 170 * s)
  c.fill()
  c.fillStyle = '#fff'
  for (const x of [205, 307]) {
    c.beginPath()
    c.arc(x * s, 290 * s, 26 * s, 0, Math.PI * 2)
    c.fill()
  }
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/png'))
  return new File([blob], 'cat.png', { type: 'image/png' })
}

const NO_IMAGE_AGENTS: AvatarGenerationApi = {
  capability: async () => ({ agents: [] }),
  antigravitySignIn: async () => 'ready',
  generate: async () => ({ ok: false, error: 'unavailable' }),
  cancel: async () => {}
}

/** Answers uploads without a runtime, with these image agents; the capability cache outlives a
 *  fixture, so it is read again from them. */
export function stubUpload(generation: AvatarGenerationApi = NO_IMAGE_AGENTS): void {
  Reflect.set(window.api, 'avatarGeneration', generation)
  refreshAvatarCapability()
  stubBots([perf])
  const runtime = window.api.runtime
  const call = runtime.call
  Reflect.set(window.api, 'runtime', {
    ...runtime,
    call: async (request: Parameters<typeof call>[0]) => {
      if (request.method === 'bots.avatar.read') {
        return { ok: true, result: { png: null, revision: perf.avatarRevision ?? 0 } }
      }
      if (request.method === 'bots.avatar.upload') {
        return { ok: true, result: { bot: { ...perf, avatar: 'upload:fixture' } } }
      }
      return call(request)
    }
  })
}

export const settle = (ms = 350): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export function dialog(): HTMLElement {
  return document.querySelector<HTMLElement>('[role="dialog"]')!
}

export async function paste(file: File): Promise<void> {
  const transfer = new DataTransfer()
  transfer.items.add(file)
  dialog().dispatchEvent(
    new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true })
  )
  await settle()
}

export async function dragOver(): Promise<void> {
  const transfer = new DataTransfer()
  transfer.items.add(new File(['x'], 'cat.png', { type: 'image/png' }))
  dialog().dispatchEvent(
    new DragEvent('dragenter', { dataTransfer: transfer, bubbles: true, cancelable: true })
  )
  await settle()
}

export function NewBot(): React.JSX.Element {
  return (
    <div className="h-[640px]">
      <NewBotDialog
        open
        onOpenChange={() => {}}
        initialName="Perf Manager"
        proposal={{ name: 'Perf Manager', purpose: '', mascot: 'D1' }}
      />
    </div>
  )
}

// Settings > Picture as the settings root draws it (that view's imports don't load in fixtures).
export function SettingsPicture(): React.JSX.Element {
  const picture = useBotPictureSetting(perf, async () => perf)
  return (
    <BotPictureButton
      bot={perf}
      picture={picture}
      avatarClassName="size-12 rounded-lg text-xl"
      className="rounded-lg"
    />
  )
}

export function Settings(): React.JSX.Element {
  return (
    <div className="flex h-[380px] items-start gap-4 p-6">
      <SettingsPicture />
      <div className="pt-3 text-lg font-semibold">{perf.name}</div>
    </div>
  )
}

export const openPicture = async (frame: HTMLElement): Promise<void> => {
  frame.querySelector<HTMLButtonElement>('button[aria-label="Edit bot picture"]')?.click()
  await settle()
}

export async function artBase64(): Promise<string> {
  const bytes = new Uint8Array(await (await artPng()).arrayBuffer())
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary)
}

/** A local image agent that answers as `result` says, or never (still running); `late` fails after a
 *  second, once the fixture has left the picker. */
export function stubGeneration(
  capability: AvatarGenerationCapability,
  result:
    | 'image'
    | 'running'
    | 'usage-limit'
    | 'no-image'
    | 'signed-out'
    | 'late-failure'
    | 'late-image',
  options?: {
    remembered?: AvatarImageAgent
    antigravitySignIn?: AvatarGenerationApi['antigravitySignIn']
  }
): () => void {
  return () => {
    // Fixtures share one page: a run left going by the one before would show here.
    resetAvatarRequestsForTests()
    useAppStore.setState((state) => ({
      settings: state.settings
        ? { ...state.settings, avatarGenerationAgent: options?.remembered }
        : state.settings
    }))
    const api: AvatarGenerationApi = {
      capability: async () => capability,
      antigravitySignIn: options?.antigravitySignIn ?? (async () => 'ready'),
      generate: async ({ agent }) => {
        if (result === 'running') {
          return new Promise(() => {})
        }
        if (result === 'usage-limit' || result === 'no-image' || result === 'signed-out') {
          return { ok: false, error: result, agent }
        }
        if (result === 'late-failure') {
          await settle(2500)
          return { ok: false, error: 'timed-out', agent }
        }
        if (result === 'late-image') {
          await settle(1200)
        }
        return {
          ok: true,
          agent,
          image: { mimeType: 'image/png', base64: await artBase64() }
        }
      },
      cancel: async () => {}
    }
    stubUpload(api)
  }
}

/** Uses the generated picture that waits. */
export async function pressUse(): Promise<void> {
  ;[...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === 'Use')
    ?.click()
  await settle()
}

/** The description field, once Generate is pressed and the field has folded open. */
export function shownField(): HTMLTextAreaElement | null {
  const box = document.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Picture description"]'
  )
  return box && !box.closest('[aria-hidden="true"]') ? box : null
}

/** Presses the action row's Generate; the rows cross-fade over 300 ms. */
export async function pressGenerate(): Promise<void> {
  document
    .querySelector<HTMLButtonElement>('button[aria-pressed="false"]:has(.lucide-sparkles)')
    ?.click()
  await settle(400)
}

export async function openGenerate(
  frame: HTMLElement,
  description?: string,
  { submit = true }: { submit?: boolean } = {}
): Promise<void> {
  await openPicture(frame)
  await pressGenerate()
  if (description === undefined) {
    return
  }
  const box = shownField()!
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
    box,
    description
  )
  box.dispatchEvent(new Event('input', { bubbles: true }))
  await settle(100)
  if (!submit) {
    return
  }
  document.querySelector<HTMLButtonElement>('button[aria-label="Generate"]')?.click()
  await settle(600)
}

export const READY: AvatarGenerationCapability = {
  agents: [
    { agent: 'codex', status: 'ready' },
    { agent: 'grok', status: 'ready' },
    { agent: 'antigravity', status: 'ready' }
  ]
}
