// @vitest-environment happy-dom

import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot } from '../../../../shared/bot-types'
import type * as BotAvatarIntakeModule from './bot-avatar-intake'
import {
  AVATAR_IMAGE_AGENTS,
  type AvatarGenerationCapability,
  type AvatarGenerationResult
} from '../../../../shared/avatar-generation/avatar-generation-contract'

const state = vi.hoisted(() => ({
  savedPng: null as string | null,
  botAvatar: 'mascot:D1' as string | null,
  revision: 1,
  errorToasts: [] as string[],
  setBot: null as ((next: Bot) => void) | null
}))

vi.mock('@/lib/bot-catalog', () => ({
  readBotAvatarPng: async () => state.savedPng,
  readBotGenerationRevision: async (_ref: unknown, revision: number, epoch?: string) => ({
    revision,
    epoch
  }),
  readHostBots: () => [
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only needs avatar and id fields.
    {
      id: 'bot-1',
      hostId: 'local',
      name: 'Scout',
      avatar: state.botAvatar,
      avatarRevision: state.revision
    } as Bot
  ],
  uploadBotAvatar: async (_ref: unknown, png: string) => {
    state.savedPng = png
    state.revision += 1
    state.botAvatar = `upload:rev-${state.revision}`
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub returns updated bot avatar fields.
    const next = {
      id: 'bot-1',
      hostId: 'local',
      name: 'Scout',
      avatar: state.botAvatar,
      avatarRevision: state.revision
    } as Bot
    state.setBot?.(next)
    return next
  }
}))

vi.mock('@/lib/bot-host-status', () => ({
  botHostHas: () => true,
  useBotHostHas: () => true
}))

vi.mock('sonner', () => ({
  toast: {
    error: (msg: string) => {
      state.errorToasts.push(String(msg))
    },
    success: () => {}
  }
}))

vi.mock('./bot-avatar-intake', async (importOriginal) => {
  const actual = await importOriginal<typeof BotAvatarIntakeModule>()
  return {
    ...actual,
    avatarPngFromBlob: async (blob: Blob) => {
      const text = await blob.text()
      if (text === 'BAD_IMAGE') {
        throw new actual.BotAvatarIntakeFailure('type')
      }
      return text || 'GENERATED_PNG'
    }
  }
})

vi.mock('./bot-update-reporting', () => ({
  updateBotReporting: async (_bot: Bot, updates: Record<string, unknown>) => {
    if (typeof updates.avatar === 'string') {
      state.botAvatar = updates.avatar
    }
    return null
  }
}))

vi.mock('./use-bot-slack-icons', () => ({
  withSlackIconPublish: <T,>(fn: T): T => fn
}))

import { useBotPictureSetting } from '../settings/bots/use-bot-picture-setting'
import { BotPictureButton } from './BotPictureButton'
import { useBotPicturePaste } from './settings-view/use-bot-picture-paste'
import { resetAvatarRequestsForTests, useBotPictureGenerating } from './avatar-generation-requests'
import { refreshAvatarCapability } from './avatar-generation-capability-store'

function initialBot(): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture bot for Settings picture host.
  return {
    id: 'bot-1',
    hostId: 'local',
    name: 'Scout',
    avatar: state.botAvatar,
    avatarRevision: state.revision
  } as Bot
}

function MountedSettings(): React.JSX.Element {
  const [bot, setBot] = useState<Bot>(initialBot)
  state.setBot = setBot
  const picture = useBotPictureSetting(bot, async () => bot)
  const onPaste = useBotPicturePaste(bot)
  const generating = useBotPictureGenerating(bot)
  return (
    <TooltipProvider>
      <div data-testid="settings-root" data-generating={String(generating)} onPaste={onPaste}>
        <BotPictureButton bot={bot} picture={picture} avatarClassName="size-12" />
      </div>
    </TooltipProvider>
  )
}

function pasteImageOn(target: HTMLElement, content: string): void {
  const file = new File([content], 'img.png', { type: 'image/png' })
  const item = { kind: 'file', type: 'image/png', getAsFile: () => file }
  const clipboardData = { items: [item], files: [file] }
  fireEvent.paste(target, { clipboardData })
}

async function openPicker(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: 'Edit bot picture' }))
  await screen.findByRole('button', { name: 'Generate' })
}

async function closePicker(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: 'Edit bot picture' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Generate' })).toBeNull())
}

async function startGeneration(prompt = 'a fox'): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: 'Generate' }))
  const input = await screen.findByRole('textbox', { name: 'Picture description' })
  fireEvent.change(input, { target: { value: prompt } })
  fireEvent.click(screen.getByRole('button', { name: 'Generate picture' }))
}

describe('mounted Settings picture ownership and controls', () => {
  beforeEach(() => {
    state.savedPng = null
    state.botAvatar = 'mascot:D1'
    state.revision = 1
    state.errorToasts = []
    state.setBot = null
  })

  afterEach(() => {
    cleanup()
    resetAvatarRequestsForTests()
    vi.unstubAllGlobals()
  })

  it('cancels a running generation on newer Settings paste, suppresses late errors/toasts and forced reopen, and keeps the pasted image', async () => {
    let resolveRun: ((result: AvatarGenerationResult) => void) | null = null
    vi.stubGlobal('api', {
      avatarGeneration: {
        capability: async (): Promise<AvatarGenerationCapability> => ({
          agents: [{ agent: 'codex', status: 'ready' }]
        }),
        generate: () =>
          new Promise<AvatarGenerationResult>((resolve) => {
            resolveRun = resolve
          }),
        cancel: async () => {}
      }
    })
    refreshAvatarCapability({ fresh: true })

    render(<MountedSettings />)
    await openPicker()
    await startGeneration('a fox')

    await waitFor(() =>
      expect(screen.getByTestId('settings-root').getAttribute('data-generating')).toBe('true')
    )
    await closePicker()

    // Newer valid paste in Settings supersedes the running generation.
    pasteImageOn(screen.getByTestId('settings-root'), 'PASTED_PNG')
    await waitFor(() => expect(state.savedPng).toBe('PASTED_PNG'))
    expect(screen.getByTestId('settings-root').getAttribute('data-generating')).toBe('false')

    // Late generation failure must not surface an error, toast, or forced Generate reopen.
    resolveRun?.({ ok: false, error: 'timed-out', agent: 'codex' })
    await new Promise((done) => setTimeout(done, 20))
    expect(state.errorToasts).toEqual([])
    expect(state.savedPng).toBe('PASTED_PNG')

    // Reopen popover: Generate is not forced open, no Use button is offered, pasted image stays saved.
    await openPicker()
    expect(screen.queryByRole('button', { name: 'Use' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Picture description' })).toBeNull()
    expect(state.savedPng).toBe('PASTED_PNG')
  })

  it('drops a waiting generated preview after a newer Settings paste so reopening cannot Use the older image', async () => {
    vi.stubGlobal('api', {
      avatarGeneration: {
        capability: async (): Promise<AvatarGenerationCapability> => ({
          agents: [{ agent: 'codex', status: 'ready' }]
        }),
        generate: async (): Promise<AvatarGenerationResult> => ({
          ok: true,
          agent: 'codex',
          image: { mimeType: 'image/png', base64: btoa('OLDER_GENERATED') }
        }),
        cancel: async () => {}
      }
    })
    refreshAvatarCapability({ fresh: true })

    render(<MountedSettings />)
    await openPicker()
    await startGeneration('a fox')

    // Preview is waiting for Use and announced in the polite completion status.
    await screen.findByRole('button', { name: 'Use' })
    const liveRegions = [...document.querySelectorAll('[aria-live="polite"]')]
    expect(liveRegions.some((node) => node.textContent === 'Generated picture ready: a fox')).toBe(
      true
    )

    await closePicker()

    // Newer valid paste in Settings replaces the bot picture.
    pasteImageOn(screen.getByTestId('settings-root'), 'NEWER_PASTE')
    await waitFor(() => expect(state.savedPng).toBe('NEWER_PASTE'))

    // Reopen popover: Generate is not forced open, older preview and Use are gone, saved image stays NEWER_PASTE.
    await openPicker()
    expect(screen.queryByRole('button', { name: 'Use' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Picture description' })).toBeNull()
    expect(state.savedPng).toBe('NEWER_PASTE')
  })

  it('preserves a valid running generation across a canceled file chooser and a failed decode', async () => {
    let resolveRun: ((result: AvatarGenerationResult) => void) | null = null
    vi.stubGlobal('api', {
      avatarGeneration: {
        capability: async (): Promise<AvatarGenerationCapability> => ({
          agents: [{ agent: 'codex', status: 'ready' }]
        }),
        generate: () =>
          new Promise<AvatarGenerationResult>((resolve) => {
            resolveRun = resolve
          }),
        cancel: async () => {}
      }
    })
    refreshAvatarCapability({ fresh: true })

    render(<MountedSettings />)
    await openPicker()
    await startGeneration('a fox')
    await waitFor(() =>
      expect(screen.getByTestId('settings-root').getAttribute('data-generating')).toBe('true')
    )

    // Canceled file chooser (empty files) leaves the run active.
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!
    fireEvent.change(fileInput, { target: { files: [] } })
    expect(screen.getByTestId('settings-root').getAttribute('data-generating')).toBe('true')

    // Failed decode on Settings paste reports an error toast but preserves the valid run.
    pasteImageOn(screen.getByTestId('settings-root'), 'BAD_IMAGE')
    await waitFor(() => expect(state.errorToasts.length).toBe(1))
    expect(screen.getByTestId('settings-root').getAttribute('data-generating')).toBe('true')

    // The preserved run still finishes and Use saves it.
    resolveRun?.({
      ok: true,
      agent: 'codex',
      image: { mimeType: 'image/png', base64: btoa('VALID_GEN') }
    })
    const useButton = await screen.findByRole('button', { name: 'Use' })
    fireEvent.click(useButton)
    await waitFor(() => expect(state.savedPng).toBe('VALID_GEN'))
  })

  it('guards composing Escape and clears stale no-agent error after automatic fallback', async () => {
    const [firstAgent, secondAgent] = AVATAR_IMAGE_AGENTS
    let resolveFresh: ((cap: AvatarGenerationCapability) => void) | null = null
    const initial: AvatarGenerationCapability = {
      agents: [
        { agent: firstAgent, status: 'ready' },
        { agent: secondAgent, status: 'ready' }
      ]
    }
    vi.stubGlobal('api', {
      avatarGeneration: {
        capability: (options?: { fresh?: boolean }): Promise<AvatarGenerationCapability> => {
          if (options?.fresh) {
            return new Promise((resolve) => {
              resolveFresh = resolve
            })
          }
          return Promise.resolve(initial)
        },
        generate: async (): Promise<AvatarGenerationResult> => ({
          ok: false,
          error: 'unavailable',
          agent: firstAgent
        }),
        cancel: async () => {}
      }
    })
    refreshAvatarCapability()

    render(<MountedSettings />)
    await openPicker()
    fireEvent.click(await screen.findByRole('button', { name: 'Generate' }))
    const input = await screen.findByRole('textbox', { name: 'Picture description' })

    // Composing Escape must not close Generate.
    const composingEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true
    })
    Object.defineProperty(composingEsc, 'isComposing', { value: true })
    input.dispatchEvent(composingEsc)
    expect(screen.queryByRole('textbox', { name: 'Picture description' })).not.toBeNull()

    // Unavailable failure shows alert, then fresh probe falls back to secondAgent and clears stale error.
    fireEvent.change(input, { target: { value: 'a fox' } })
    fireEvent.click(screen.getByRole('button', { name: 'Generate picture' }))
    await screen.findByRole('alert')
    await waitFor(() => expect(resolveFresh).not.toBeNull())
    resolveFresh?.({ agents: [{ agent: secondAgent, status: 'ready' }] })
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(screen.getByRole('button', { name: 'Generate picture' }).hasAttribute('disabled')).toBe(
      false
    )

    // Non-composing Escape closes Generate.
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    )
    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: 'Picture description' })).toBeNull()
    )
  })
})
